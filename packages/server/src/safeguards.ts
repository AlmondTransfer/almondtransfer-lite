// The service-wide safeguards (DECISIONS D19, D47; ARCHITECTURE.md, "Usage, limits and safeguards").
// Before each costly action the API reads what each safeguard measures, in two small reads (gauges and
// today's usage_daily rows, both kept by triggers: migrations 0005 and 0007), and:
//   - at 80% of a threshold, alerts the operator;
//   - past 100%, alerts again and refuses new requests and uploads with "busy". Downloads are only
//     alerted on, and deletion is never checked.
// Each alert is sent once a day per safeguard and level. Actions running at the same moment can each
// pass, so a threshold can be passed by what was already under way: they bound cost, not exactly.
// An alert says which safeguard and how full, and nothing about any request or person.
import type { Deps } from "./api.ts";
import type { Plan } from "./plan.ts";
import { rows, sql } from "./sql.ts";

export type Safeguard = keyof Plan["safeguards"];

const LABELS: Record<Safeguard, string> = {
  storedBytes: "Bytes stored",
  newBytesPerDay: "New bytes today",
  requestsPerDay: "Requests today",
  downloadsPerDay: "Downloads today",
};

export const utcDay = (now: number) => new Date(now).toISOString().slice(0, 10);

/** What each safeguard measures now. */
export async function gauges(
  deps: Pick<Deps, "db">,
  now: number,
): Promise<Record<Safeguard, number>> {
  const [kept, today] = await deps.db.batch([
    sql(`SELECT name, value FROM gauges`),
    sql(
      `SELECT type, count, bytes FROM usage_daily WHERE day = ?`,
      utcDay(now),
    ),
  ]);
  const gauge = (name: string) =>
    Number(kept?.find((row) => row["name"] === name)?.["value"] ?? 0);
  const of = (type: string, field: "count" | "bytes") =>
    Number(today?.find((row) => row["type"] === type)?.[field] ?? 0);
  return {
    storedBytes: gauge("stored_bytes"),
    // What arrived today and what is on its way. An upload given up no longer counts, or starting and
    // dropping large files would use up the day without sending a byte.
    newBytesPerDay: of("upload_completed", "bytes") + gauge("uploading_bytes"),
    requestsPerDay: of("request_created", "count"),
    downloadsPerDay: of("download_issued", "count"),
  };
}

/** Checks an action that would add `adding` to the safeguards named. Returns false if it is to be
 * refused: past 100% of any of them, unless `refuse` is false. */
export async function guard(
  deps: Deps,
  where: string,
  adding: Partial<Record<Safeguard, number>>,
  refuse = true,
): Promise<boolean> {
  const now = deps.now();
  const current = await gauges(deps, now);
  let allowed = true;
  for (const [name, extra] of Object.entries(adding) as [Safeguard, number][]) {
    const limit = deps.plan.safeguards[name];
    const after = current[name] + extra;
    if (after > limit) {
      if (refuse) allowed = false;
      await alert(deps, where, name, 100, now, current[name], limit, refuse);
    } else if (after >= 0.8 * limit)
      await alert(deps, where, name, 80, now, after, limit, refuse);
  }
  return allowed;
}

/** Sends the operator an alert once a UTC day for each name and level. One that cannot be sent is
 * forgotten, so the next action tries again. */
export async function alertOnce(
  deps: Pick<Deps, "db" | "alert" | "onError">,
  day: string,
  name: string,
  level: number,
  subject: string,
  text: string,
): Promise<void> {
  const [recorded] = await rows(
    deps.db,
    sql(
      `INSERT INTO alerts (day, name, level) VALUES (?, ?, ?)
       ON CONFLICT DO NOTHING RETURNING day`,
      day,
      name,
      level,
    ),
  );
  if (!recorded || !deps.alert) return;
  try {
    await deps.alert(subject, text);
  } catch (error) {
    await deps.db.batch([
      sql(
        `DELETE FROM alerts WHERE day = ? AND name = ? AND level = ?`,
        day,
        name,
        level,
      ),
    ]);
    deps.onError?.(error);
  }
}

async function alert(
  deps: Deps,
  where: string,
  name: Safeguard,
  level: 80 | 100,
  now: number,
  value: number,
  limit: number,
  refuses: boolean,
): Promise<void> {
  const amount = (n: number) =>
    name === "storedBytes" || name === "newBytesPerDay"
      ? `${(n / 1024 ** 3).toFixed(1)} GB`
      : String(n);
  // Written as a short letter: a one-line alert was taken for spam by the operator's mail service.
  const subject = `Safety alert on ${where}: ${LABELS[name]} at ${String(level)}%`;
  const effect =
    level === 100
      ? refuses
        ? "New requests and uploads are refused until it falls back below the limit. Downloads and deletion still work."
        : "Downloads still work."
      : refuses
        ? "Nothing is refused yet. At the limit, new requests and uploads will be refused until it falls back below; downloads and deletion will still work."
        : "Downloads keep working, at the limit too.";
  const text = [
    `One of the safety limits on ${where} is ${level === 100 ? "used up" : "80% used"}.`,
    "",
    `${LABELS[name]}: ${amount(value)} of a limit of ${amount(limit)}.`,
    "",
    effect,
    "",
    "This alert is sent once a day for each limit and level. The limits are in the service's plan.",
    "",
  ].join("\n");
  await alertOnce(deps, utcDay(now), name, level, subject, text);
}
