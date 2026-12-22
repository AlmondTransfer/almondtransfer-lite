// Emails to a request's owner when files arrive, if they ask for them (DECISIONS D75). The address is
// used only once the link in a first email, sent to it, has been opened. The sweep then sends one email
// for the files that arrived together. An email says how many, and where the inbox is, without its secret:
// the server never has it, nor any name (L1, L2). The address goes when the link ends.
import {
  equal,
  fromBase64url,
  random,
  toBase64url,
} from "@almondtransfer-lite/crypto/bytes";
import type { Deps } from "./api.ts";
import type { Message } from "./mail.ts";
import { alertOnce, utcDay } from "./safeguards.ts";
import { rows, sql, type Row, type Statement } from "./sql.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Files are told of once none has arrived for this long and none is on its way. */
const QUIET = MINUTE;
/** ...or once the first of them has waited this long. */
const LONGEST_WAIT = 30 * MINUTE;
/** An email that could not be sent is tried again every ten minutes, and after this many failures in a row
 * the address is dropped. */
const RETRY_MINUTES = 10;
const FAILURES = 6;

// ---- The words ----

const PRODUCT = "Almond Transfer Lite";

/** One email, as text and as HTML with the same words. Every word is ours: nothing a stranger wrote. */
function letter(
  to: string,
  subject: string,
  words: { title: string; before: string[]; button: string; link: string },
  after: string[],
  stop?: string,
): Message {
  const { title, before, button, link } = words;
  const p = (text: string) =>
    `<p style="margin:0 0 16px;font-size:16px;line-height:24px">${text}</p>`;
  const small = (text: string) =>
    `<p style="margin:0 0 12px;font-size:14px;line-height:20px;color:#465d52">${text}</p>`;
  return {
    to,
    subject,
    text: [
      title,
      "",
      ...before.flatMap((line) => [line, ""]),
      `${button}:`,
      link,
      "",
      ...after.flatMap((line) => [line, ""]),
      ...(stop === undefined ? [] : ["To stop these emails:", stop, ""]),
      PRODUCT,
      "",
    ].join("\n"),
    html: [
      `<!doctype html><html lang="en"><body style="margin:0;background:#f8f7f2;color:#102e25;font-family:Arial,Helvetica,sans-serif">`,
      `<div style="max-width:560px;margin:0 auto;background:#ffffff">`,
      `<div style="padding:20px 32px;background:#102e25;color:#ffffff;font-size:16px;font-weight:bold">${PRODUCT}</div>`,
      `<div style="padding:32px">`,
      `<h1 style="margin:0 0 16px;font-size:24px;line-height:32px">${title}</h1>`,
      ...before.map(p),
      `<p style="margin:24px 0"><a href="${link}" style="display:inline-block;padding:14px 24px;background:#102e25;color:#ffffff;font-size:16px;font-weight:bold;text-decoration:none">${button}</a></p>`,
      ...after.map(small),
      ...(stop === undefined
        ? []
        : [
            small(
              `<a href="${stop}" style="color:#465d52">Stop these emails</a>`,
            ),
          ]),
      `</div></div></body></html>`,
    ].join("\n"),
  };
}

/** The page that turns the emails on or stops them (packages/web/src/emails.ts). */
const answerLink = (
  origin: string,
  id: string,
  token: string,
  answer: "on" | "stop",
) => `${origin}/e/${id}#${answer === "stop" ? "stop." : ""}${token}`;

export function confirmEmail(
  origin: string,
  id: string,
  to: string,
  token: string,
): Message {
  const where = new URL(origin).hostname;
  return letter(
    to,
    `Confirm your email for ${where}`,
    {
      title: "Get an email when files arrive?",
      before: [
        `Someone, we hope you, asked us to write to this address when files arrive in an inbox on ${where}.`,
      ],
      button: "Confirm my email",
      link: answerLink(origin, id, token, "on"),
    },
    [
      "If it wasn't you, do nothing. You won't hear about any files, and we delete your address when the link ends.",
    ],
  );
}

export function arrivedEmail(
  origin: string,
  id: string,
  to: string,
  token: string,
  files: number,
  firstDeleted: number,
): Message {
  const where = new URL(origin).hostname;
  const many = files === 1 ? "A file" : `${String(files)} files`;
  const time = new Date(firstDeleted)
    .toISOString()
    .slice(0, 16)
    .replace("T", " at ");
  return letter(
    to,
    `${many} arrived in your inbox`,
    {
      title: `${many} arrived in your inbox`,
      before: [
        files === 1
          ? `Someone sent you a file on ${where}. It is deleted on ${time} (UTC), so download it before then.`
          : `Someone sent you files on ${where}. The first of them is deleted on ${time} (UTC), so download them before then.`,
      ],
      button: "Open your inbox",
      link: `${origin}/o/${id}`,
    },
    [
      "This opens in the browser where you made your links. Anywhere else, open the inbox link you saved. We can't put it in this email, because it never reaches us.",
      "Open only files you expect, from people you trust.",
    ],
    answerLink(origin, id, token, "stop"),
  );
}

// ---- Asking for them, confirming and stopping ----

/** Stores the address for a request, not yet confirmed, and sends it the first email. */
export async function signUp(
  deps: Deps & Required<Pick<Deps, "mail">>,
  id: string,
  email: string,
): Promise<void> {
  const token = toBase64url(random(32));
  await deps.db.batch([
    sql(
      `INSERT INTO notices (request_id, email, token) VALUES (?, ?, ?)
       ON CONFLICT (request_id) DO UPDATE
         SET email = excluded.email, token = excluded.token, confirmed_at = NULL,
             pending_since = NULL, failures = 0`,
      id,
      email,
      token,
    ),
  ]);
  try {
    await deps.mail.send(confirmEmail(deps.mail.origin, id, email, token));
  } catch (error) {
    await deps.db.batch([
      sql(`DELETE FROM notices WHERE request_id = ? AND token = ?`, id, token),
    ]);
    throw error;
  }
}

export async function noticeOf(
  db: Deps["db"],
  id: string,
): Promise<Row | undefined> {
  const [found] = await rows(
    db,
    sql(
      `SELECT n.email, n.token, n.confirmed_at FROM notices n JOIN requests r ON r.id = n.request_id
       WHERE n.request_id = ? AND r.deleted_at IS NULL`,
      id,
    ),
  );
  return found;
}

/** Confirms the address, or deletes it. False if `token` is not the one in its emails. */
export async function answerNotice(
  deps: Deps,
  id: string,
  token: Uint8Array,
  on: boolean,
): Promise<boolean> {
  const found = await noticeOf(deps.db, id);
  if (!found || !equal(fromBase64url(String(found["token"])), token))
    return false;
  await deps.db.batch([
    on
      ? // Files that came before the address was confirmed are told of too.
        sql(
          `UPDATE notices SET confirmed_at = ?,
             pending_since = (SELECT min(arrived_at) FROM files
                              WHERE request_id = notices.request_id AND state = 'complete')
           WHERE request_id = ? AND token = ? AND confirmed_at IS NULL`,
          deps.now(),
          id,
          String(found["token"]),
        )
      : sql(
          `DELETE FROM notices WHERE request_id = ? AND token = ?`,
          id,
          String(found["token"]),
        ),
  ]);
  return true;
}

/** Notes that the file just completed by `event` is to be told of. */
export const arrivedStatement = (
  fileId: string,
  event: string,
  now: number,
): Statement =>
  sql(
    `UPDATE notices SET pending_since = coalesce(pending_since, ?)
     WHERE confirmed_at IS NOT NULL
       AND request_id = (SELECT request_id FROM files WHERE id = ? AND last_event = ?)`,
    now,
    fileId,
    event,
  );

// ---- How many ----

/** Counts one email of today's; false once there have been `most`. The operator is told as they run out. */
export async function countEmail(
  deps: Pick<Deps, "db" | "plan" | "now" | "alert" | "onError">,
  most = deps.plan.emailsPerDay,
): Promise<boolean> {
  const day = utcDay(deps.now());
  const all = deps.plan.emailsPerDay;
  const [counted] = await rows(
    deps.db,
    sql(
      `INSERT INTO emails_daily (day, sent) VALUES (?, 1)
       ON CONFLICT (day) DO UPDATE SET sent = sent + 1 WHERE sent < ?
       RETURNING sent`,
      day,
      most,
    ),
  );
  const level =
    counted === undefined ? 100 : Number(counted["sent"]) >= 0.8 * all ? 80 : 0;
  if (level > 0)
    await alertOnce(
      deps,
      day,
      "emails",
      level,
      `Safety alert: emails to inbox owners today, ${level === 100 ? "at the limit" : "80% used"}`,
      [
        `Emails that tell people their files arrived: at most ${String(all)} a day, and first emails, which ask`,
        "people to confirm their address, only while less than half are used.",
        "",
        level === 100
          ? "Some of today's are not sent: those about files wait until tomorrow (UTC), and first emails are refused. Links and files still work."
          : "Nothing is held back yet.",
        "",
        "This alert is sent once a day for each level. The limit is emailsPerDay in the service's plan.",
        "",
      ].join("\n"),
    );
  return counted !== undefined;
}

// ---- The sweep's part ----

/** Owners to be told now, those who have waited longest first. */
export const toTell = (now: number, batch: number): Statement =>
  sql(
    `SELECT n.request_id, n.email, n.token, n.pending_since,
            (SELECT count(*) FROM files f WHERE f.request_id = n.request_id
               AND f.state = 'complete' AND f.arrived_at >= n.pending_since) AS files,
            (SELECT min(f.expires_at) FROM files f WHERE f.request_id = n.request_id
               AND f.state = 'complete' AND f.arrived_at >= n.pending_since) AS first_deleted
     FROM notices n JOIN requests r ON r.id = n.request_id
     WHERE n.pending_since IS NOT NULL AND r.deleted_at IS NULL AND n.failures <= ?
       AND (n.pending_since <= ?
            OR NOT EXISTS (SELECT 1 FROM files f WHERE f.request_id = n.request_id
                             AND (f.state = 'uploading' OR f.arrived_at > ?)))
     ORDER BY n.pending_since LIMIT ?`,
    Math.floor(now / MINUTE) % RETRY_MINUTES === 0 ? FAILURES : 0,
    now - LONGEST_WAIT,
    now - QUIET,
    batch,
  );

/** Deletes the addresses of links that have ended and have nothing left to tell, except of a link locked
 * for the police (D73). The table holds only live links' rows, so this reads few. */
export const forgetStatement = (now: number): Statement =>
  sql(
    `DELETE FROM notices WHERE request_id IN (
       SELECT n.request_id FROM notices n JOIN requests r ON r.id = n.request_id
       WHERE r.held_until IS NULL
         AND (r.deleted_at IS NOT NULL OR r.expires_at <= ?
              OR (n.pending_since IS NULL AND (r.expires_at <= ? OR r.closed_at IS NOT NULL))))`,
    now - DAY,
    now,
  );

export async function tellOwners(deps: Deps, batch: number): Promise<void> {
  const { mail } = deps;
  const now = deps.now();
  if (mail)
    for (const row of await rows(deps.db, toTell(now, batch))) {
      const id = String(row["request_id"]);
      const since = Number(row["pending_since"]);
      // Claimed first, so two runs at once send one email. A file that arrives from here on is a new one.
      const claimed = await rows(
        deps.db,
        sql(
          `UPDATE notices SET pending_since = NULL
           WHERE request_id = ? AND pending_since = ? RETURNING request_id`,
          id,
          since,
        ),
      );
      const files = Number(row["files"]);
      if (claimed.length === 0 || files === 0) continue;
      const back = (failed: 0 | 1) =>
        sql(
          `UPDATE notices SET pending_since = min(coalesce(pending_since, ?), ?), failures = failures + ?
           WHERE request_id = ?`,
          since,
          since,
          failed,
          id,
        );
      if (!(await countEmail(deps))) {
        await deps.db.batch([back(0)]);
        break;
      }
      try {
        await mail.send(
          arrivedEmail(
            mail.origin,
            id,
            String(row["email"]),
            String(row["token"]),
            files,
            Number(row["first_deleted"]),
          ),
        );
        await deps.db.batch([
          sql(
            `UPDATE notices SET failures = 0 WHERE request_id = ? AND failures > 0`,
            id,
          ),
        ]);
      } catch (error) {
        deps.onError?.(error);
        await deps.db.batch([
          back(1),
          sql(
            `DELETE FROM notices WHERE request_id = ? AND failures >= ?`,
            id,
            FAILURES,
          ),
        ]);
      }
    }
  await deps.db.batch([forgetStatement(now)]);
}
