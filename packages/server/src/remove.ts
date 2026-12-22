// Removing files' objects from the bucket, for the API's deletes and the sweep (DECISIONS D46). A file
// is marked deleted or aborted first, which ends all access to it; this then removes what the bucket
// holds of it and records it as gone. A file the bucket refuses is left for the next sweep. A locked
// request's files are apart, under held/, until its lock ends (held.ts, D73).
import type { Deps } from "./api.ts";
import { rows, sql, type SqlValue, type Statement } from "./sql.ts";

export const objectKey = (requestId: string, fileId: string) =>
  `files/${requestId}/${fileId}`;
/** Where a locked request's file is moved: out of reach of the bucket's own rule, which deletes what is
 * under files/ after 7 days. */
export const heldKey = (requestId: string, fileId: string) =>
  `held/${requestId}/${fileId}`;

/** Selects up to `limit` files that are deleted or aborted and not yet gone, `where` narrowing them. */
export function notGone(
  limit: number,
  where = "",
  ...params: SqlValue[]
): Statement {
  return sql(
    `SELECT id, request_id, upload_id, arrived_at, held FROM files
     WHERE state IN ('deleted', 'aborted') AND gone_at IS NULL ${where} LIMIT ?`,
    ...params,
    limit,
  );
}

/** Removes the files `select` finds and marks them gone. Returns how many were removed and how many failed. */
export async function removeObjects(
  deps: Pick<Deps, "db" | "storage" | "now" | "onError">,
  select: Statement,
): Promise<{ removed: number; failed: number }> {
  const files = await rows(deps.db, select);
  const gone: string[] = [];
  for (const file of files) {
    const ids = [String(file["request_id"]), String(file["id"])] as const;
    const key = objectKey(...ids);
    try {
      // A file that never arrived may still have an unfinished upload, or a finished one not yet recorded.
      if (file["arrived_at"] === null)
        await deps.storage.abortUpload(key, String(file["upload_id"]));
      await deps.storage.remove(key);
      if (file["held"] !== null) await deps.storage.remove(heldKey(...ids));
      gone.push(String(file["id"]));
    } catch (error) {
      deps.onError?.(error);
    }
  }
  if (gone.length > 0)
    await deps.db.batch([
      sql(
        `UPDATE files SET gone_at = ? WHERE id IN (SELECT value FROM json_each(?))`,
        deps.now(),
        JSON.stringify(gone),
      ),
    ]);
  return { removed: gone.length, failed: files.length - gone.length };
}
