// The sweep (DECISIONS D46; ARCHITECTURE.md, "Expiry and deletion"), run every minute: a cron trigger
// on Workers (worker.ts), a timer on Node (main.ts). Each run:
//   1. takes down the links whose time to come down after a report has passed (D73); marks as deleted
//      the files past their time, and those with no downloads left once their last download has had time
//      to finish, counting their bytes as deleted (D19); marks as aborted the uploads whose link has
//      stopped taking files, and those whose sender has gone quiet (D68); ends the locks whose time is
//      over; and clears a request's sealed name and message once its link has stopped, as nothing reads
//      them after, unless it is locked;
//   2. removes from the bucket up to `batch` files that are deleted or aborted and not yet gone;
//   3. moves one locked link's file to held/, and reminds the operator of locks that wait for them (held.ts);
//   4. emails the owners who asked for it that files arrived, and deletes the addresses of links that
//      have ended (notices.ts; D75);
//   5. purges the rows of requests deleted or ended more than keepRowsDays ago, reports older than
//      keepReportsDays, and usage records and alerts older than keepUsageDays (a trigger has already
//      added each usage record to the daily totals, D47), and the per-visitor counts and salts of days
//      that are over (D48, D75).
// Every step can be repeated: a run that stops halfway is finished by the next. The bucket's lifecycle
// rules are the backstop if the sweep stops running.
import { random, toBase64url } from "@almondtransfer-lite/crypto/bytes";
import type { Deps } from "./api.ts";
import { moveHeld, remindHeld } from "./held.ts";
import { tellOwners } from "./notices.ts";
import type { Plan } from "./plan.ts";
import { notGone, removeObjects } from "./remove.ts";
import { utcDay } from "./safeguards.ts";
import { sql, type Statement } from "./sql.ts";

const DAY = 24 * 60 * 60 * 1000;
/** Emails to owners in one run. */
const TELL_BATCH = 10;
/** Requests purged in one run, so a run stays short. */
const PURGE_BATCH = 100;

const newId = () => toBase64url(random(16));

/** Step 1. One usage record per request, its id the event's and the request's. */
export function markStatements(now: number, plan: Plan): Statement[] {
  const reported = newId();
  const expired = newId();
  const drained = newId();
  const deletedBytes = (event: string) =>
    sql(
      `INSERT INTO usage (id, at, type, request_id, bytes)
       SELECT ? || '.' || request_id, ?, 'bytes_deleted', request_id, sum(body_size) FROM files
       WHERE last_event = ? GROUP BY request_id`,
      event,
      now,
      event,
    );
  return [
    sql(
      `UPDATE files SET state = 'deleted', card = NULL, last_event = ?
       WHERE state = 'complete'
         AND request_id IN (SELECT id FROM requests WHERE takedown_at <= ?)`,
      reported,
      now,
    ),
    deletedBytes(reported),
    sql(
      `UPDATE requests SET deleted_at = coalesce(deleted_at, ?), sealed_note = NULL, takedown_at = NULL
       WHERE takedown_at <= ?`,
      now,
      now,
    ),
    sql(
      `UPDATE files SET state = 'deleted', card = NULL, last_event = ?
       WHERE state = 'complete' AND expires_at <= ?`,
      expired,
      now,
    ),
    deletedBytes(expired),
    sql(
      `UPDATE files SET state = 'deleted', card = NULL, last_event = ?
       WHERE state = 'complete' AND drained_at IS NOT NULL AND drained_at <= ?`,
      drained,
      now - plan.drainedGraceSeconds * 1000,
    ),
    deletedBytes(drained),
    sql(
      `UPDATE files SET state = 'aborted'
       WHERE state = 'uploading'
         AND EXISTS (SELECT 1 FROM requests r WHERE r.id = files.request_id
                     AND (r.deleted_at IS NOT NULL OR r.closed_at IS NOT NULL OR r.expires_at <= ?))`,
      now,
    ),
    sql(
      `UPDATE files SET state = 'aborted' WHERE state = 'uploading' AND active_at <= ?`,
      now - plan.quietUploadSeconds * 1000,
    ),
    sql(
      `UPDATE requests SET sealed_note = NULL, held_until = NULL WHERE held_until <= ?`,
      now,
    ),
    sql(
      `UPDATE requests SET sealed_note = NULL
       WHERE sealed_note IS NOT NULL AND expires_at <= ? AND held_until IS NULL`,
      now,
    ),
  ];
}

/** Step 5. */
export function purgeStatements(now: number, plan: Plan): Statement[] {
  const rowsBefore = now - plan.keepRowsDays * DAY;
  const finished = `SELECT id FROM (
      SELECT id FROM requests WHERE deleted_at IS NOT NULL AND deleted_at <= ? AND held_until IS NULL
      UNION ALL
      SELECT id FROM requests WHERE deleted_at IS NULL AND expires_at + keep_for <= ?
    ) LIMIT ${String(PURGE_BATCH)}`;
  // Whole UTC days only.
  const usageBefore = Math.floor((now - plan.keepUsageDays * DAY) / DAY) * DAY;
  return [
    sql(
      `DELETE FROM files WHERE gone_at IS NOT NULL AND request_id IN (${finished})`,
      rowsBefore,
      rowsBefore,
    ),
    sql(
      `DELETE FROM requests WHERE id IN (${finished})
         AND NOT EXISTS (SELECT 1 FROM files WHERE files.request_id = requests.id)`,
      rowsBefore,
      rowsBefore,
    ),
    sql(
      `DELETE FROM reports WHERE at <= ?
         AND request_id NOT IN (SELECT id FROM requests WHERE held_until IS NOT NULL)`,
      now - plan.keepReportsDays * DAY,
    ),
    sql(`DELETE FROM usage WHERE at < ?`, usageBefore),
    sql(
      `DELETE FROM alerts WHERE day < ?`,
      new Date(usageBefore).toISOString().slice(0, 10),
    ),
    // A visitor's count, and the salt that hides their address, go once their day is over (D48).
    sql(`DELETE FROM visitors WHERE day < ?`, utcDay(now)),
    sql(`DELETE FROM salts WHERE day < ?`, utcDay(now)),
    sql(`DELETE FROM emails_daily WHERE day < ?`, utcDay(now)),
  ];
}

/** One run. `batch` is the most files removed from the bucket: each costs one or two of the
 * platform's subrequests, of which a Worker on Cloudflare's free plan has 50 per run. Moving a locked
 * file costs at most 10. */
export async function sweep(
  deps: Deps,
  batch: number,
): Promise<{ removed: number; failed: number }> {
  const now = deps.now();
  await deps.db.batch(markStatements(now, deps.plan));
  const result = await removeObjects(deps, notGone(batch));
  await moveHeld(deps);
  await remindHeld(deps);
  await tellOwners(deps, TELL_BATCH);
  await deps.db.batch(purgeStatements(now, deps.plan));
  return result;
}
