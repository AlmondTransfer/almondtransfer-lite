// What is done about a reported request (D57, D73; docs/TAKEDOWN.md), as statements on the database: for the
// people who run the instance, through scripts/takedown.ts (Cloudflare's D1 API) and selfhost/takedown.ts
// (the image's SQLite file), and for the API and the sweep, where the plan has a report do it.
//
//   Taken down   what its owner's delete does, without the owner's token: every use ends at once, its name
//                and message are cleared, and its files are marked deleted, so the sweep removes them from
//                the bucket within minutes.
//   Locked       every use ends at once, and to everyone it looks deleted, but its files, name and message
//                are kept, encrypted as they are, for the police.
//                A locked file's expires_at is its request's held_until, so the sweep deletes it then as
//                it would any other.
//
// Its reports stay either way, for their own days. Each statement may be run again, alone or with the
// others, and changes nothing more: D1's API does not promise to apply a batch all or none. The values are
// passed as text, which D1's API requires, and cast.
import type { Plan } from "./plan.ts";
import { sql, type Row, type Sql, type Statement } from "./sql.ts";

const ID = /^[A-Za-z0-9_-]{22}$/;
const DAY = 24 * 60 * 60 * 1000;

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

const number = (value: number) => String(Math.trunc(value));
function checked(id: string): string {
  if (!ID.test(id)) throw new Error("takedown: not a request id");
  return id;
}
/** For a file: its request is not locked. */
const NOT_LOCKED = `NOT EXISTS (SELECT 1 FROM requests r
                                WHERE r.id = files.request_id AND r.held_until IS NOT NULL)`;

/** Takes a request down now. A locked one stays as it is. */
export function takedownStatements(id: string, now: number): Statement[] {
  const at = number(now);
  return [
    // Every use ends: the API serves only requests not deleted.
    sql(
      `UPDATE requests SET deleted_at = coalesce(deleted_at, CAST(? AS INTEGER)), sealed_note = NULL,
                           takedown_at = NULL
       WHERE id = ? AND held_until IS NULL`,
      at,
      checked(id),
    ),
    // The bytes deleted, counted once (D19), before the files are marked.
    sql(
      `INSERT OR IGNORE INTO usage (id, at, type, request_id, bytes)
       SELECT 'takedown.' || ?, CAST(? AS INTEGER), 'bytes_deleted', ?, sum(body_size) FROM files
       WHERE request_id = ? AND state = 'complete' AND ${NOT_LOCKED} HAVING count(*) > 0`,
      id,
      at,
      id,
      id,
    ),
    sql(
      `UPDATE files SET state = 'deleted', card = NULL
       WHERE request_id = ? AND state IN ('uploading', 'complete') AND ${NOT_LOCKED}`,
      id,
    ),
  ];
}

/** Has the sweep take a request down at `at`, unless it is gone already, due already, or kept. */
export function takeDownAtStatement(id: string, at: number): Statement {
  return sql(
    `UPDATE requests SET takedown_at = CAST(? AS INTEGER)
     WHERE id = ? AND takedown_at IS NULL AND deleted_at IS NULL AND kept_at IS NULL`,
    number(at),
    checked(id),
  );
}

/** The operator read a report and keeps the request. */
export function keepStatement(id: string, now: number): Statement {
  return sql(
    `UPDATE requests SET kept_at = CAST(? AS INTEGER), takedown_at = NULL
     WHERE id = ? AND deleted_at IS NULL`,
    number(now),
    checked(id),
  );
}

/** A locked request's files are kept until its held_until, whatever their own time or downloads left. */
const filesFollow = (id: string) =>
  sql(
    `UPDATE files SET held = coalesce(held, 0), drained_at = NULL,
                      expires_at = (SELECT held_until FROM requests WHERE id = files.request_id)
     WHERE request_id = ? AND state = 'complete' AND NOT ${NOT_LOCKED}`,
    id,
  );

/** Locks a request until `until`. One already locked keeps its own time. */
export function lockStatements(
  id: string,
  now: number,
  until: number,
): Statement[] {
  return [
    sql(
      `UPDATE requests SET deleted_at = coalesce(deleted_at, CAST(? AS INTEGER)), takedown_at = NULL,
                           held_until = CAST(? AS INTEGER)
       WHERE id = ? AND held_until IS NULL`,
      number(now),
      number(until),
      checked(id),
    ),
    filesFollow(id),
  ];
}

/** Moves the end of a lock, and notes the day the police were told, if given. */
export function lockedUntilStatements(
  id: string,
  until: number,
  notifiedAt?: number,
): Statement[] {
  return [
    sql(
      `UPDATE requests SET held_until = CAST(? AS INTEGER),
                           notified_at = coalesce(CAST(nullif(?, '') AS INTEGER), notified_at)
       WHERE id = ? AND held_until IS NOT NULL`,
      number(until),
      notifiedAt === undefined ? "" : number(notifiedAt),
      checked(id),
    ),
    filesFollow(id),
  ];
}

/** Where a request stands: its times, its files still usable and still in the bucket, and its reports.
 * No row: there is no such request, or its rows are already purged. */
export function statusStatement(id: string): Statement {
  return sql(
    `SELECT r.deleted_at, r.takedown_at, r.kept_at, r.held_until, r.notified_at,
       (SELECT count(*) FROM files WHERE request_id = r.id AND state IN ('uploading', 'complete')
                                     AND r.held_until IS NULL) AS usable,
       (SELECT count(*) FROM files WHERE request_id = r.id AND gone_at IS NULL) AS in_bucket,
       (SELECT count(*) FROM reports WHERE request_id = r.id) AS reports
     FROM requests r WHERE r.id = ?`,
    checked(id),
  );
}

const time = (value: unknown) => new Date(Number(value)).toISOString();

/** The status row in one line, naming only the request's id. */
export function statusLine(
  id: string,
  row: Row | undefined,
  now: number,
): string {
  if (row === undefined)
    return `${id}: no such request, or its records are already purged`;
  const { deleted_at, takedown_at, kept_at, held_until, notified_at } = row;
  const locked = held_until !== null && Number(held_until) > now;
  const state = locked
    ? `locked for the police, its files kept until ${time(held_until)}, ${
        notified_at === null
          ? "no police notice recorded"
          : `police notice of ${time(notified_at).slice(0, 10)}`
      }`
    : deleted_at !== null
      ? `deleted ${time(deleted_at)}`
      : `not deleted${takedown_at === null ? "" : `, comes down ${time(takedown_at)}`}${
          kept_at === null ? "" : `, kept ${time(kept_at)}`
        }`;
  const inBucket = Number(row["in_bucket"]);
  const left =
    inBucket > 0 && deleted_at !== null && !locked
      ? ` (the sweep removes them within minutes)`
      : "";
  return `${id}: ${state}; files usable: ${String(row["usable"])}; in the bucket: ${String(inBucket)}${left}; reports: ${String(row["reports"])}`;
}

// ---- The tools ----

/** What the tools can be asked, and whether it takes a value. With none of them, a request is taken down. */
const ACTIONS = {
  "--status": false,
  "--keep": false,
  "--hold": false,
  "--notified": true,
  "--until": true,
  "--release": false,
  "--export": true,
} as const;
export type Action = keyof typeof ACTIONS | "take down";

export const ACTIONS_HELP = `  (nothing)          take it down now and delete its files
  --status           say where it stands, and change nothing
  --keep             keep it: you read its report, and found nothing wrong
  --hold             lock it, and keep its files for the police
  --notified <day>   the police were told on that day, as 2026-12-31: its files are kept 21 days after it
  --until <day>      keep it locked to the end of that day, for example because a court orders it
  --release          end the lock and delete its files
  --export <new directory>
                     save its records and encrypted files there`;

/**
 * The tools' arguments: one action anywhere, the rest in order. Undefined if they cannot be used. Not
 * `parseArgs`, which takes an id that starts with "-" (one in 64) for options.
 */
export function takedownArgs(
  args: readonly string[],
): { action: Action; value: string; positionals: string[] } | undefined {
  let action: Action = "take down";
  let value = "";
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (!Object.hasOwn(ACTIONS, arg)) {
      positionals.push(arg);
      continue;
    }
    if (action !== "take down") return undefined;
    action = arg as keyof typeof ACTIONS;
    if (ACTIONS[action]) {
      value = args[++i] ?? "";
      if (value === "") return undefined;
    }
  }
  return { action, value, positionals };
}

/** The start of a day written as 2026-12-31, in UTC. */
function dayStart(value: string): number {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(value) : NaN;
  if (Number.isNaN(at) || !time(at).startsWith(value))
    throw new Error("takedown: write the day as 2026-12-31");
  return at;
}
/** The end of the day that starts at `at` in UTC, wherever in the world it is. */
const dayEnd = (at: number) => at + 2 * DAY;

function statementsFor(
  id: string,
  action: Action,
  value: string,
  now: number,
  plan: Plan,
): Statement[] {
  switch (action) {
    case "--status":
    case "--export":
      return [];
    case "--keep":
      return [keepStatement(id, now)];
    case "--hold":
      return lockStatements(id, now, now + plan.holdDays * DAY);
    case "--notified": {
      const day = dayStart(value);
      // A wrong year must not end the lock at once, nor keep it for a year.
      if (day > now + DAY || day < now - plan.noticeDays * DAY)
        throw new Error("takedown: that day is not in the last few weeks");
      return lockedUntilStatements(
        id,
        dayEnd(day + plan.noticeDays * DAY),
        day,
      );
    }
    case "--until": {
      const end = dayEnd(dayStart(value));
      if (end - 2 * DAY < now)
        throw new Error("takedown: that day is not in the future");
      return lockedUntilStatements(id, end);
    }
    case "--release":
      return lockedUntilStatements(id, now);
    case "take down":
      return takedownStatements(id, now);
  }
}

/** Why the action did nothing, from where the request stands after it. */
function refused(action: Action, row: Row | undefined): string | undefined {
  if (row === undefined) return undefined;
  const locked = row["held_until"] !== null;
  if (action === "take down" && locked)
    return "it is locked for the police: to end that and delete its files, use --release";
  if (action === "--keep" && row["deleted_at"] !== null)
    return "it is already gone, and cannot come back";
  if (/^--(notified|until|release)$/.test(action) && !locked)
    return "it is not locked: use --hold first";
  return undefined;
}

/** Does what a tool was asked, and returns where the request then stands, in one line. */
export async function takeAction(
  db: Sql,
  id: string,
  { action, value }: { action: Action; value: string },
  now: number,
  plan: Plan,
): Promise<string> {
  const results = await db.batch([
    ...statementsFor(id, action, value, now, plan),
    statusStatement(id),
  ]);
  const row = results.at(-1)?.[0];
  const line = statusLine(id, row, now);
  const problem = refused(action, row);
  if (problem !== undefined)
    throw new Error(`takedown: nothing changed, as ${problem}\n${line}`);
  return line;
}
