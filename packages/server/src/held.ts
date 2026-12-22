// Links locked for the police (D73; takedown.ts has the lock itself).
// The sweep moves their files to held/, where the bucket's own rule deletes nothing, and reminds the
// operator each day while no notice to the police is recorded. Nothing here opens a file: they stay
// encrypted, and no download URL is ever made for one.
import type { Deps } from "./api.ts";
import { heldKey, objectKey } from "./remove.ts";
import { alertOnce, utcDay } from "./safeguards.ts";
import { rows, sql } from "./sql.ts";
import { StorageError } from "./storage.ts";

const DAY = 24 * 60 * 60 * 1000;

/** One locked file still under files/, a different one each time, so one that fails holds up no other. */
export const toMove = sql(
  `SELECT id, request_id, body_size FROM files WHERE held = 0 AND state = 'complete'
   ORDER BY random() LIMIT 1`,
);

/** Moves one locked file to held/: copied, its size checked, recorded, and only then taken from files/. */
export async function moveHeld(
  deps: Pick<Deps, "db" | "storage" | "onError">,
): Promise<void> {
  const [file] = await rows(deps.db, toMove);
  if (!file) return;
  const ids = [String(file["request_id"]), String(file["id"])] as const;
  const [from, to] = [objectKey(...ids), heldKey(...ids)];
  const size = Number(file["body_size"]);
  try {
    await deps.storage.copy(from, to, size);
    if ((await deps.storage.size(to)) !== size)
      throw new StorageError("hold: the copy is not whole");
    const moved = await rows(
      deps.db,
      sql(
        `UPDATE files SET held = 1 WHERE id = ? AND state = 'complete' RETURNING id`,
        ids[1],
      ),
    );
    // If the lock ended meanwhile, its files are being deleted: the copy goes too.
    await deps.storage.remove(moved.length > 0 ? from : to);
  } catch (error) {
    deps.onError?.(error);
  }
}

export const waiting = (before: number) =>
  sql(
    `SELECT id, held_until FROM requests
     WHERE held_until IS NOT NULL AND held_until <= ? AND notified_at IS NULL ORDER BY held_until`,
    before,
  );

/** Once a day, the links locked for a day or more with no notice to the police recorded. */
export async function remindHeld(
  deps: Pick<Deps, "db" | "plan" | "now" | "alert" | "onError">,
): Promise<void> {
  const now = deps.now();
  // A lock ends holdDays after it began, so one that ends a day sooner began a day ago.
  const locked = await rows(
    deps.db,
    waiting(now + (deps.plan.holdDays - 1) * DAY),
  );
  if (locked.length === 0) return;
  await alertOnce(
    deps,
    utcDay(now),
    "held",
    0,
    `Waiting for you: ${String(locked.length)} locked, and no police notice recorded`,
    [
      "These links are locked for the police, and no notice to them is recorded. Unless one is, their files are",
      "deleted on the day shown.",
      "",
      ...locked.map(
        (row) =>
          `${String(row["id"])}: ${utcDay(Number(row["held_until"]))} (UTC)`,
      ),
      "",
      "What to do is in the email of the link's report; the commands are in docs/TAKEDOWN.md. This reminder",
      "comes once a day.",
      "",
    ].join("\n"),
  );
}
