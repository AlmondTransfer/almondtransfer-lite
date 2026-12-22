// A takedown, by the people who run the instance (D57; docs/TAKEDOWN.md): what its owner's delete does
// (api.ts, deleteRequest), without the owner's token. Every use of the request ends at once, its name and
// message are cleared, and its files are marked deleted, so the sweep removes them from the bucket within
// minutes. Its reports stay, for their own days. Run by scripts/takedown.ts (Cloudflare's D1 API) and
// selfhost/takedown.ts (the image's SQLite file).
//
// Each statement may be run again, alone or with the others, and changes nothing more: D1's API does not
// promise to apply a batch all or none. The values are passed as text, which D1's API requires, and cast.
import { sql, type Row, type Statement } from "./sql.ts";

const ID = /^[A-Za-z0-9_-]{22}$/;

/** The request's id, from a request link, an inbox link, a share link or the id itself. What follows # is never read. */
export function requestIdFrom(input: string): string {
  const text = input.trim();
  if (ID.test(text)) return text;
  let path: string;
  try {
    path = new URL(text).pathname;
  } catch {
    throw new Error("takedown: give a request link or its id");
  }
  const id = /^\/[ros]\/([A-Za-z0-9_-]{22})$/.exec(path)?.[1];
  if (id === undefined)
    throw new Error("takedown: give a request link or its id");
  return id;
}

/**
 * The tools' arguments: `--status` anywhere, the rest in order. Not `parseArgs`, which takes an id that
 * starts with "-" (one in 64) for options.
 */
export function takedownArgs(args: readonly string[]): {
  status: boolean;
  positionals: string[];
} {
  return {
    status: args.includes("--status"),
    positionals: args.filter((arg) => arg !== "--status"),
  };
}

export function takedownStatements(id: string, now: number): Statement[] {
  if (!ID.test(id)) throw new Error("takedown: not a request id");
  const at = String(Math.trunc(now));
  return [
    // Every use ends: the API serves only requests not deleted.
    sql(
      `UPDATE requests SET deleted_at = coalesce(deleted_at, CAST(? AS INTEGER)), sealed_note = NULL
       WHERE id = ?`,
      at,
      id,
    ),
    // The bytes deleted, counted once (D19), before the files are marked.
    sql(
      `INSERT OR IGNORE INTO usage (id, at, type, request_id, bytes)
       SELECT 'takedown.' || ?, CAST(? AS INTEGER), 'bytes_deleted', ?, sum(body_size) FROM files
       WHERE request_id = ? AND state = 'complete' HAVING count(*) > 0`,
      id,
      at,
      id,
      id,
    ),
    sql(
      `UPDATE files SET state = 'deleted', card = NULL
       WHERE request_id = ? AND state IN ('uploading', 'complete')`,
      id,
    ),
  ];
}

/** Where a request stands: when it was deleted, its files still usable and still in the bucket, and its
 * reports. No row: there is no such request, or its rows are already purged. */
export function statusStatement(id: string): Statement {
  if (!ID.test(id)) throw new Error("takedown: not a request id");
  return sql(
    `SELECT r.deleted_at AS deleted_at,
       (SELECT count(*) FROM files WHERE request_id = r.id AND state IN ('uploading', 'complete')) AS usable,
       (SELECT count(*) FROM files WHERE request_id = r.id AND gone_at IS NULL) AS in_bucket,
       (SELECT count(*) FROM reports WHERE request_id = r.id) AS reports
     FROM requests r WHERE r.id = ?`,
    id,
  );
}

/** The status row in one line, naming only the request's id. */
export function statusLine(id: string, row: Row | undefined): string {
  if (row === undefined)
    return `${id}: no such request, or its records are already purged`;
  const at = row["deleted_at"];
  const state =
    at === null || at === undefined
      ? "not deleted"
      : `deleted ${new Date(Number(at)).toISOString()}`;
  const inBucket = Number(row["in_bucket"]);
  const left =
    inBucket > 0 && at !== null && at !== undefined
      ? ` (the sweep removes them within minutes)`
      : "";
  return `${id}: ${state}; files usable: ${String(row["usable"])}; in the bucket: ${String(inBucket)}${left}; reports: ${String(row["reports"])}`;
}
