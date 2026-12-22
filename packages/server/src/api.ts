// The API (ARCHITECTURE.md, "API") on web-standard Request and Response, so the same code runs on
// Cloudflare Workers and on Node. Every limit is checked here, from the plan (L7). Tokens travel only in
// request bodies, never in URLs. Nothing here logs a body.
import {
  concat,
  equal,
  fromBase64url,
  random,
  toBase64url,
  utf8,
} from "@almondtransfer-lite/crypto/bytes";
import {
  CARD_MAX,
  SEALED_NOTE_MAX,
  bodySize,
} from "@almondtransfer-lite/crypto/format";
import {
  HUMAN_TOKEN_MAX,
  HumanCheckUnavailable,
  type HumanCheck,
} from "./human.ts";
import { isEmail, mailbox, type Mail } from "./mail.ts";
import {
  answerNotice,
  arrivedStatement,
  countEmail,
  noticeOf,
  signUp,
} from "./notices.ts";
import { NO_LIMIT, type Plan } from "./plan.ts";
import { notGone, objectKey, removeObjects } from "./remove.ts";
import { countToday, oneVisitor, type Limiter, type RateKind } from "./rate.ts";
import { CHILD_ABUSE, isReason } from "./reasons.ts";
import { mailReport } from "./report-mail.ts";
import { guard } from "./safeguards.ts";
import type {
  Done,
  DownloadIssued,
  EmailAsked,
  FileList,
  FileStarted,
  PartUrls,
  Refused,
  RequestCreated,
  RequestForSender,
  ShareFinished,
} from "./replies.ts";
import { rows, sql, type Sql } from "./sql.ts";
import { StorageError, type Storage } from "./storage.ts";
import {
  lockStatements,
  statusStatement,
  takeDownAtStatement,
} from "./takedown.ts";

export interface Deps {
  readonly db: Sql;
  readonly storage: Storage;
  readonly plan: Plan;
  /** The time, in milliseconds since 1970. */
  readonly now: () => number;
  /** Told of unexpected errors, which become a plain 500. */
  readonly onError?: (error: unknown) => void;
  /** Sends the operator an alert from the safeguards (safeguards.ts). */
  readonly alert?: (subject: string, text: string) => Promise<void>;
  /** Sends email to the owners of requests who ask for it (notices.ts). Without it, none is offered. */
  readonly mail?: Mail;
  /** Counts each visitor's calls a minute (rate.ts). */
  readonly limiter?: Limiter;
  /** This call's visitor: the address the platform gives, for per-visitor limits. Never stored. */
  readonly visitor?: string;
  /** The bot check (human.ts). Without it, no call may carry a token. */
  readonly human?: HumanCheck;
}

/** A refusal: an HTTP status and a short code that the app turns into a sentence. */
class Refusal extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

const refuse = (status: number, code: string) => new Refusal(status, code);
const badRequest = () => refuse(400, "bad-request");

const DAY = 24 * 60 * 60 * 1000;
const BODY_MAX = 64 * 1024;
const TOKEN_LENGTH = 32;
const ID_LENGTH = 16;
// FORMAT.md section 1: an age1pq1… recipient. Its length is fixed; the tests check it on real keys.
const RECIPIENT = /^age1pq1[02-9ac-hj-np-z]{1952}$/;
const NOTE_VERSION = 0x01;
const NOTE_MIN = 1 + 12 + 16; // version, nonce, tag (FORMAT.md section 3)
const AGE_MAGIC = utf8("age-encryption.org/v1\n");
const ETAG = /^"?[0-9A-Za-z-]{1,128}"?$/;
const LIVE = "('uploading', 'complete')"; // file states that count against the limits

const headers = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers });
const done = () => json(200, { ok: true } satisfies Done);

// ---- Reading input ----

/** A JSON object with every one of `fields`, and nothing else but `optional` ones. */
function bodyObject(
  text: string,
  fields: readonly string[],
  optional: readonly string[],
): Record<string, unknown> {
  const value: unknown = JSON.parse(text);
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("expected a JSON object");
  const keys = Object.keys(value);
  if (
    !fields.every((field) => keys.includes(field)) ||
    !keys.every((key) => fields.includes(key) || optional.includes(key))
  )
    throw new Error("unexpected JSON fields");
  return value as Record<string, unknown>;
}

async function readBody(
  request: Request,
  fields: readonly string[],
  optional: readonly string[] = [],
): Promise<Record<string, unknown>> {
  const type = request.headers.get("content-type") ?? "";
  if (!/^application\/json\s*(;|$)/i.test(type)) throw badRequest();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = request.body?.getReader();
  for (;;) {
    if (!reader) break;
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > BODY_MAX) {
      await reader.cancel();
      throw refuse(413, "request-too-large");
    }
    chunks.push(value);
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(
      concat(...chunks),
    );
    return bodyObject(text, fields, optional);
  } catch {
    throw badRequest();
  }
}

function bytesField(value: unknown, length?: number): Uint8Array {
  if (typeof value !== "string") throw badRequest();
  try {
    return fromBase64url(value, length);
  } catch {
    throw badRequest();
  }
}

function integer(value: unknown, min: number, max: number): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  )
    throw badRequest();
  return value;
}

/** One of the plan's choices: anything else is refused, not clamped (ARCHITECTURE.md). */
function choice(value: unknown, choices: readonly number[]): number {
  if (typeof value !== "number" || !choices.includes(value)) throw badRequest();
  return value;
}

function isId(text: string): boolean {
  try {
    fromBase64url(text, ID_LENGTH);
    return true;
  } catch {
    return false;
  }
}

const newId = () => toBase64url(random(ID_LENGTH));
const host = (request: Request) => new URL(request.url).hostname;

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)),
  );
}

/**
 * The bot check's token, `check` in the body (D54). An instance with the check needs one; an instance
 * without it refuses one, so a page and a server set up differently fail at once.
 */
function humanField(deps: Deps, value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value === "" || deps.human === undefined)
    throw badRequest();
  return value;
}

async function checkHuman(deps: Deps, value: unknown): Promise<void> {
  const token = humanField(deps, value);
  if (deps.human === undefined) return;
  if (token === undefined || token.length > HUMAN_TOKEN_MAX)
    throw refuse(403, "human-check-failed");
  let passed: boolean;
  try {
    passed = await deps.human(token);
  } catch (error) {
    if (!(error instanceof HumanCheckUnavailable)) throw error;
    deps.onError?.(error);
    throw refuse(503, "human-check-unavailable");
  }
  if (!passed) throw refuse(403, "human-check-failed");
}

/** FORMAT.md section 5: hash the token and compare with the stored hash in constant time. */
async function checkToken(value: unknown, stored: Uint8Array): Promise<void> {
  const token = bytesField(value, TOKEN_LENGTH);
  if (!equal(await sha256(token), stored)) throw refuse(403, "forbidden");
}

/**
 * Checks the right to change a request or its files: its owner token, or for a share its manage token.
 * A share's link gives the owner token to everyone who has it, so here a share refuses that token
 * (FORMAT.md section 1b).
 */
async function checkManager(
  found: RequestRow,
  body: Record<string, unknown>,
): Promise<void> {
  const { ownerToken, manageToken } = body;
  if (found.manage_token_hash === null) {
    if (manageToken !== undefined) throw badRequest();
    await checkToken(ownerToken, found.owner_token_hash);
  } else {
    if (ownerToken !== undefined) throw refuse(403, "forbidden");
    await checkToken(manageToken, found.manage_token_hash);
  }
}
const EITHER_TOKEN = ["ownerToken", "manageToken"] as const;

// ---- Rows ----

interface RequestRow {
  id: string;
  expires_at: number;
  closed_at: number | null;
  deleted_at: number | null;
  recipient: string;
  owner_token_hash: Uint8Array;
  /** Set for a share only (FORMAT.md section 1b). */
  manage_token_hash: Uint8Array | null;
  sealed_note: Uint8Array | null;
  max_bytes: number;
  max_files: number;
  downloads_per_file: number;
  /** Every file ever started on it, given up or not. */
  files_started: number;
}

interface FileRow {
  id: string;
  request_id: string;
  body_size: number;
  part_size: number;
  part_count: number;
  upload_id: string;
  upload_token_hash: Uint8Array;
  state: "uploading" | "complete" | "aborted" | "deleted";
  /** When its sender last asked for part URLs, or started it. */
  active_at: number | null;
  downloads_per_file: number;
  /** With no limit, it counts down from 0. */
  downloads_left: number;
  /** When the file is deleted; set when it arrives. */
  kept_until: number | null;
  /** When the request's link stops taking files. */
  link_expires_at: number;
  closed_at: number | null;
  owner_token_hash: Uint8Array;
}

/** A request that has not been deleted, or 404. */
async function findRequest(db: Sql, id: string): Promise<RequestRow> {
  const [row] = (await rows(
    db,
    sql(`SELECT * FROM requests WHERE id = ? AND deleted_at IS NULL`, id),
  )) as unknown as RequestRow[];
  if (!row) throw refuse(404, "not-found");
  return row;
}

/** A file whose request has not been deleted, with its request's times and owner, or 404. */
async function findFile(db: Sql, id: string): Promise<FileRow> {
  const [row] = (await rows(
    db,
    sql(
      `SELECT f.id, f.request_id, f.body_size, f.part_size, f.part_count, f.upload_id,
              f.upload_token_hash, f.state, f.active_at, f.downloads_left,
              f.expires_at AS kept_until,
              r.expires_at AS link_expires_at, r.closed_at, r.owner_token_hash,
              r.downloads_per_file
       FROM files f JOIN requests r ON r.id = f.request_id
       WHERE f.id = ? AND r.deleted_at IS NULL`,
      id,
    ),
  )) as unknown as FileRow[];
  if (!row) throw refuse(404, "not-found");
  return row;
}

function notExpired(expiresAt: number, now: number): void {
  if (now >= expiresAt) throw refuse(410, "expired");
}

async function used(
  db: Sql,
  requestId: string,
): Promise<{ files: number; bytes: number }> {
  const [row] = await rows(
    db,
    sql(
      `SELECT count(*) AS files, coalesce(sum(size), 0) AS bytes
       FROM files WHERE request_id = ? AND state IN ${LIVE}`,
      requestId,
    ),
  );
  return { files: Number(row?.["files"]), bytes: Number(row?.["bytes"]) };
}

/** How many more files may be started: those a request allows and some to spare (D68). Without this, one
 * sender could start and give up files without end, each start costing more than the last. */
const startsLeft = (plan: Plan, request: RequestRow) =>
  request.max_files + plan.spareStarts - request.files_started;

/** Refuses a new file of `size` bytes if the request has no room for it. */
async function checkRoom(
  deps: Deps,
  request: RequestRow,
  size: number,
): Promise<void> {
  const { files, bytes } = await used(deps.db, request.id);
  if (files >= request.max_files || startsLeft(deps.plan, request) <= 0)
    throw refuse(409, "too-many-files");
  if (bytes + size > request.max_bytes) throw refuse(409, "too-large");
}

/** How long a URL may work: the plan's lifetime, never past `expiresAt`. */
function urlSeconds(lifetime: number, expiresAt: number, now: number): number {
  const left = Math.floor((expiresAt - now) / 1000);
  if (left < 1) throw refuse(410, "expired");
  return Math.min(lifetime, left);
}

function partLength(file: FileRow, part: number): number {
  return part < file.part_count
    ? file.part_size
    : file.body_size - (file.part_count - 1) * file.part_size;
}

// ---- The requester ----

async function createRequest(request: Request, deps: Deps): Promise<Response> {
  const body = await readBody(
    request,
    [
      "recipient",
      "ownerTokenHash",
      "sealedNote",
      "expiresIn",
      "maxBytes",
      "maxFiles",
      "downloadsPerFile",
    ],
    ["check"],
  );
  const { plan } = deps;
  const expiresIn = choice(body["expiresIn"], plan.expiresIn);
  return keepRequest(request, deps, body, {
    manageTokenHash: null,
    opensFor: expiresIn, // one choice sets both clocks (DECISIONS D32)
    keepFor: expiresIn,
    maxBytes: choice(body["maxBytes"], plan.maxBytes),
    maxFiles: choice(body["maxFiles"], plan.maxFiles),
    downloadsPerFile: choice(body["downloadsPerFile"], plan.downloadsPerFile),
  });
}

/** A share: a request whose files only its maker adds, then finishes (D71; FORMAT.md section 1b). */
async function createShare(request: Request, deps: Deps): Promise<Response> {
  const body = await readBody(
    request,
    [
      "recipient",
      "ownerTokenHash",
      "manageTokenHash",
      "sealedNote",
      "expiresIn",
      "downloadsPerFile",
    ],
    ["check"],
  );
  const { share } = deps.plan;
  if (!share.on) throw refuse(403, "sharing-off");
  return keepRequest(request, deps, body, {
    manageTokenHash: bytesField(body["manageTokenHash"], 32),
    opensFor: share.uploadSeconds,
    keepFor: choice(body["expiresIn"], share.expiresIn),
    maxBytes: share.maxBytes,
    maxFiles: share.maxFiles,
    downloadsPerFile: choice(body["downloadsPerFile"], share.downloadsPerFile),
  });
}

interface Terms {
  readonly manageTokenHash: Uint8Array | null;
  /** How long it takes files, in seconds. */
  readonly opensFor: number;
  /** How long its files are kept, in seconds. */
  readonly keepFor: number;
  readonly maxBytes: number;
  readonly maxFiles: number;
  readonly downloadsPerFile: number;
}

/** Checks the rest of a new request or share, and stores it. */
async function keepRequest(
  request: Request,
  deps: Deps,
  body: Record<string, unknown>,
  terms: Terms,
): Promise<Response> {
  if (
    typeof body["recipient"] !== "string" ||
    !RECIPIENT.test(body["recipient"])
  )
    throw badRequest();
  const recipient = body["recipient"];
  const ownerTokenHash = bytesField(body["ownerTokenHash"], 32);
  const sealedNote = bytesField(body["sealedNote"]);
  if (
    sealedNote.length < NOTE_MIN ||
    sealedNote.length > SEALED_NOTE_MAX ||
    sealedNote[0] !== NOTE_VERSION
  )
    throw badRequest();

  await checkHuman(deps, body["check"]);
  const counted = terms.manageTokenHash === null ? "requests" : "shares";
  if (
    deps.visitor !== undefined &&
    !(await countToday(
      deps,
      deps.visitor,
      counted,
      counted === "shares"
        ? deps.plan.sharesPerVisitorPerDay
        : deps.plan.requestsPerVisitorPerDay,
    ))
  )
    throw refuse(429, "too-many-today");
  if (!(await guard(deps, host(request), { requestsPerDay: 1 })))
    throw refuse(503, "busy");
  const now = deps.now();
  const id = newId();
  const expiresAt = now + terms.opensFor * 1000;
  const event = newId();
  await deps.db.batch([
    sql(
      `INSERT INTO requests (id, created_at, expires_at, keep_for, recipient, owner_token_hash,
                             manage_token_hash, sealed_note, max_bytes, max_files,
                             downloads_per_file, last_event)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      now,
      expiresAt,
      terms.keepFor * 1000,
      recipient,
      ownerTokenHash,
      terms.manageTokenHash,
      sealedNote,
      terms.maxBytes,
      terms.maxFiles,
      terms.downloadsPerFile,
      event,
    ),
    sql(
      `INSERT INTO usage (id, at, type, request_id, bytes) VALUES (?, ?, 'request_created', ?, 0)`,
      event,
      now,
      id,
    ),
  ]);
  return json(201, {
    requestId: id,
    expiresAt,
    emails: deps.mail !== undefined && terms.manageTokenHash === null,
  } satisfies RequestCreated);
}

/** The owner asks for an email when files arrive (D75): their address is stored, and a first email sent
 * to it, whose link confirms it. */
async function askForEmail(
  request: Request,
  deps: Deps,
  id: string,
): Promise<Response> {
  const body = await readBody(request, ["ownerToken", "email"]);
  const { mail, plan } = deps;
  if (mail === undefined) throw refuse(403, "emails-off");
  const found = await findRequest(deps.db, id);
  // Everyone with a share's link has its owner token, and no files arrive in it.
  if (found.manage_token_hash !== null) throw refuse(403, "forbidden");
  await checkToken(body["ownerToken"], found.owner_token_hash);
  notExpired(found.expires_at, deps.now());
  if (found.closed_at !== null) throw refuse(409, "closed");
  const { email } = body;
  if (!isEmail(email)) throw refuse(400, "bad-email");
  const already = await noticeOf(deps.db, id);
  if (already?.["email"] === email && already["confirmed_at"] !== null)
    return json(200, { confirmed: true } satisfies EmailAsked);
  for (const [who, most] of [
    [deps.visitor, plan.confirmsPerVisitorPerDay],
    // An "@" is in no visitor's address, so the two never share a count.
    [mailbox(email), plan.confirmsPerAddressPerDay],
  ] as const)
    if (who !== undefined && !(await countToday(deps, who, "confirms", most)))
      throw refuse(429, "too-many-emails");
  if (!(await countEmail(deps, Math.ceil(plan.emailsPerDay / 2))))
    throw refuse(503, "emails-busy");
  try {
    await signUp({ ...deps, mail }, id, email);
  } catch (error) {
    deps.onError?.(error);
    throw refuse(503, "email-failed");
  }
  return json(200, { confirmed: false } satisfies EmailAsked);
}

/** Someone opened the link in one of those emails: it confirms the address, or stops them. */
async function answerEmail(
  request: Request,
  deps: Deps,
  id: string,
): Promise<Response> {
  const body = await readBody(request, ["token", "on"]);
  if (typeof body["on"] !== "boolean") throw badRequest();
  const token = bytesField(body["token"], TOKEN_LENGTH);
  if (!(await answerNotice(deps, id, token, body["on"])))
    throw refuse(404, "not-found");
  return done();
}

async function listFiles(
  request: Request,
  deps: Deps,
  id: string,
): Promise<Response> {
  const body = await readBody(request, ["ownerToken"]);
  const found = await findRequest(deps.db, id);
  await checkToken(body["ownerToken"], found.owner_token_hash);
  const now = deps.now();
  const files = await rows(
    deps.db,
    sql(
      `SELECT id, delivery_id, arrived_at, expires_at, body_size, card, downloads_left FROM files
       WHERE request_id = ? AND state = 'complete' AND expires_at > ? ORDER BY arrived_at, id`,
      id,
      now,
    ),
  );
  // A request whose link has expired lives on while any of its files is kept.
  if (files.length === 0) notExpired(found.expires_at, now);
  return json(200, {
    expiresAt: found.expires_at,
    closed: found.closed_at !== null,
    share: found.manage_token_hash !== null,
    files: files.map((file) => ({
      fileId: String(file["id"]),
      deliveryId: String(file["delivery_id"]),
      arrivedAt: Number(file["arrived_at"]),
      expiresAt: Number(file["expires_at"]),
      bodySize: Number(file["body_size"]),
      card: toBase64url(file["card"] as Uint8Array),
      downloads: found.downloads_per_file - Number(file["downloads_left"]),
      downloadsLeft: left(
        found.downloads_per_file,
        Number(file["downloads_left"]),
      ),
    })),
  } satisfies FileList);
}

/** The downloads a file has left, for a reply: null when there is no limit. */
const left = (perFile: number, downloadsLeft: number) =>
  perFile === NO_LIMIT ? null : downloadsLeft;

async function downloadFile(
  request: Request,
  deps: Deps,
  id: string,
): Promise<Response> {
  const body = await readBody(request, ["ownerToken"]);
  const file = await findFile(deps.db, id);
  await checkToken(body["ownerToken"], file.owner_token_hash);
  const now = deps.now();
  if (file.state !== "complete" || file.kept_until === null)
    throw refuse(404, "not-found");
  notExpired(file.kept_until, now);
  await guard(deps, host(request), { downloadsPerDay: 1 }, false);
  // Sign first: a download is counted only once its URL exists.
  const url = await deps.storage.downloadUrl(
    objectKey(file.request_id, file.id),
    urlSeconds(deps.plan.downloadUrlSeconds, file.kept_until, now),
  );
  const event = newId();
  const [updated] = await deps.db.batch([
    sql(
      `UPDATE files SET downloads_left = downloads_left - 1, last_event = ?,
                        drained_at = CASE WHEN downloads_left = 1 THEN ? ELSE drained_at END
       WHERE id = ? AND state = 'complete' AND expires_at > ?
         AND (downloads_left > 0 OR ${file.downloads_per_file === NO_LIMIT ? "TRUE" : "FALSE"})
         AND request_id IN (SELECT id FROM requests WHERE deleted_at IS NULL)
       RETURNING downloads_left`,
      event,
      now,
      id,
      now,
    ),
    sql(
      `INSERT INTO usage (id, at, type, request_id, bytes)
       SELECT last_event, ?, 'download_issued', request_id, body_size FROM files
       WHERE id = ? AND last_event = ?`,
      now,
      id,
      event,
    ),
  ]);
  const [row] = updated ?? [];
  if (!row) throw refuse(409, "no-downloads-left");
  return json(200, {
    url,
    bodySize: file.body_size,
    downloadsLeft: left(file.downloads_per_file, Number(row["downloads_left"])),
  } satisfies DownloadIssued);
}

async function closeRequest(
  request: Request,
  deps: Deps,
  id: string,
): Promise<Response> {
  const body = await readBody(request, ["ownerToken"]);
  const found = await findRequest(deps.db, id);
  if (found.manage_token_hash !== null) throw badRequest(); // a share is finished instead
  await checkToken(body["ownerToken"], found.owner_token_hash);
  const now = deps.now();
  notExpired(found.expires_at, now);
  await deps.db.batch([
    sql(
      `UPDATE requests SET closed_at = ? WHERE id = ? AND closed_at IS NULL`,
      now,
      id,
    ),
  ]);
  return done();
}

/** Ends a share's uploads and starts its time: from now its link works, and its files are kept, for as
 * long as chosen. Asked again, as after an answer lost on its way back, it says the same. */
async function finishShare(
  request: Request,
  deps: Deps,
  id: string,
): Promise<Response> {
  const body = await readBody(request, ["manageToken"]);
  const found = await findRequest(deps.db, id);
  await checkManager(found, body); // refuses a request that asks for files, which has no such token
  const now = deps.now();
  notExpired(found.expires_at, now);
  const event = newId();
  await deps.db.batch([
    sql(
      `UPDATE requests SET closed_at = ?, expires_at = ? + keep_for, last_event = ?
       WHERE id = ? AND closed_at IS NULL AND deleted_at IS NULL
         AND EXISTS (SELECT 1 FROM files WHERE request_id = requests.id AND state = 'complete')`,
      now,
      now,
      event,
      id,
    ),
    sql(
      `UPDATE files SET expires_at = (SELECT expires_at FROM requests WHERE id = files.request_id)
       WHERE request_id = ? AND state = 'complete'
         AND EXISTS (SELECT 1 FROM requests WHERE id = ? AND last_event = ?)`,
      id,
      id,
      event,
    ),
  ]);
  const finished = await findRequest(deps.db, id);
  if (finished.closed_at === null) throw refuse(409, "nothing-shared");
  return json(200, {
    expiresAt: finished.expires_at,
  } satisfies ShareFinished);
}

/** Deletes a request and its files, at any time. Up to removeAtOnce files leave the bucket now, the
 * rest with the sweep (DECISIONS D46). */
async function deleteRequest(
  request: Request,
  deps: Deps,
  id: string,
): Promise<Response> {
  const body = await readBody(request, [], EITHER_TOKEN);
  const [found] = (await rows(
    deps.db,
    sql(`SELECT * FROM requests WHERE id = ?`, id),
  )) as unknown as RequestRow[];
  if (!found) throw refuse(404, "not-found");
  await checkManager(found, body);
  if (found.deleted_at === null) {
    const now = deps.now();
    const event = newId();
    await deps.db.batch([
      sql(
        `UPDATE requests SET deleted_at = ?, sealed_note = NULL, last_event = ?
         WHERE id = ? AND deleted_at IS NULL`,
        now,
        event,
        id,
      ),
      sql(
        `INSERT INTO usage (id, at, type, request_id, bytes)
         SELECT last_event, ?, 'bytes_deleted', id,
                (SELECT coalesce(sum(body_size), 0) FROM files WHERE request_id = ? AND state = 'complete')
         FROM requests WHERE id = ? AND last_event = ?`,
        now,
        id,
        id,
        event,
      ),
      sql(
        `UPDATE files SET state = 'deleted', card = NULL
         WHERE request_id = ? AND state IN ${LIVE}
           AND EXISTS (SELECT 1 FROM requests WHERE id = ? AND last_event = ?)`,
        id,
        id,
        event,
      ),
    ]);
  }
  await removeObjects(
    deps,
    notGone(deps.plan.removeAtOnce, "AND request_id = ?", id),
  );
  return done();
}

/** Deletes some of a request's files, at any time; the bucket as deleteRequest. */
async function removeFiles(
  request: Request,
  deps: Deps,
  id: string,
): Promise<Response> {
  const body = await readBody(request, ["fileIds"], EITHER_TOKEN);
  const ids = body["fileIds"];
  if (
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > Math.max(...deps.plan.maxFiles) ||
    !ids.every((fileId) => typeof fileId === "string" && isId(fileId)) ||
    new Set(ids).size !== ids.length
  )
    throw badRequest();
  const fileIds = ids as string[];
  const found = await findRequest(deps.db, id);
  await checkManager(found, body);
  const now = deps.now();
  const event = newId();
  // One parameter for the list: D1 binds at most 100 per statement.
  const listed = JSON.stringify(fileIds);
  await deps.db.batch([
    sql(
      `UPDATE files SET state = 'deleted', card = NULL, last_event = ?
       WHERE request_id = ? AND state = 'complete' AND id IN (SELECT value FROM json_each(?))
         AND request_id IN (SELECT id FROM requests WHERE deleted_at IS NULL)`,
      event,
      id,
      listed,
    ),
    sql(
      `INSERT INTO usage (id, at, type, request_id, bytes)
       SELECT ?, ?, 'bytes_deleted', ?, sum(body_size) FROM files
       WHERE request_id = ? AND last_event = ? GROUP BY request_id`,
      event,
      now,
      id,
      id,
      event,
    ),
  ]);
  await removeObjects(
    deps,
    notGone(
      deps.plan.removeAtOnce,
      "AND request_id = ? AND id IN (SELECT value FROM json_each(?))",
      id,
      listed,
    ),
  );
  return done();
}

// ---- The sender ----

async function getRequest(
  _request: Request,
  deps: Deps,
  id: string,
): Promise<Response> {
  const found = await findRequest(deps.db, id);
  notExpired(found.expires_at, deps.now());
  const { files, bytes } = await used(deps.db, id);
  return json(200, {
    format: 1,
    recipient: found.recipient,
    sealedNote: toBase64url(found.sealed_note ?? new Uint8Array(0)),
    expiresAt: found.expires_at,
    open: found.closed_at === null,
    share: found.manage_token_hash !== null,
    limits: {
      maxBytes: found.max_bytes,
      maxFiles: found.max_files,
      downloadsPerFile: found.downloads_per_file,
    },
    filesLeft: Math.max(
      0,
      Math.min(found.max_files - files, startsLeft(deps.plan, found)),
    ),
    bytesLeft: Math.max(0, found.max_bytes - bytes),
  } satisfies RequestForSender);
}

async function createFile(
  request: Request,
  deps: Deps,
  id: string,
): Promise<Response> {
  const body = await readBody(
    request,
    ["size", "deliveryId"],
    ["check", "manageToken"],
  );
  const { plan } = deps;
  const size = integer(body["size"], 0, Math.max(...plan.maxBytes));
  const deliveryId = body["deliveryId"];
  if (typeof deliveryId !== "string" || !isId(deliveryId)) throw badRequest();
  const now = deps.now();
  const found = await findRequest(deps.db, id);
  const share = found.manage_token_hash !== null;
  // Anyone with a request link may send files; only a share's maker may add to it.
  if (share) {
    if (body["manageToken"] === undefined) throw refuse(403, "forbidden");
    await checkManager(found, { manageToken: body["manageToken"] });
  } else if (body["manageToken"] !== undefined) throw badRequest();
  notExpired(found.expires_at, now);
  if (found.closed_at !== null) throw refuse(409, "closed");
  await checkRoom(deps, found, size);
  // One check covers the files sent together: the first of a delivery to this request needs it. A
  // share's maker passed one to make it.
  if (!share && (await newDelivery(deps.db, id, deliveryId)))
    await checkHuman(deps, body["check"]);
  else humanField(deps, body["check"]);

  const total = bodySize(size);
  if (
    !(await guard(deps, host(request), {
      storedBytes: total,
      newBytesPerDay: total,
    }))
  )
    throw refuse(503, "busy");
  const partCount = Math.max(1, Math.ceil(total / plan.partSize));
  const fileId = newId();
  const key = objectKey(id, fileId);
  const uploadId = await deps.storage.startUpload(key);
  const uploadToken = random(TOKEN_LENGTH);
  const event = newId();
  // The limits are checked again inside the insert, so two senders at once cannot both pass.
  const [inserted] = await deps.db.batch([
    sql(
      `INSERT INTO files (id, request_id, delivery_id, created_at, size, body_size, part_size,
                          part_count, upload_id, upload_token_hash, state, active_at,
                          downloads_left, last_event)
       SELECT ?, r.id, ?, ?, ?, ?, ?, ?, ?, ?, 'uploading', ?, r.downloads_per_file, ?
       FROM requests r
       WHERE r.id = ? AND r.deleted_at IS NULL AND r.closed_at IS NULL AND r.expires_at > ?
         AND r.files_started < r.max_files + ?
         AND (SELECT count(*) FROM files f WHERE f.request_id = r.id AND f.state IN ${LIVE})
             < r.max_files
         AND (SELECT coalesce(sum(f.size), 0) FROM files f WHERE f.request_id = r.id AND f.state IN ${LIVE})
             + ? <= r.max_bytes
       RETURNING id`,
      fileId,
      deliveryId,
      now,
      size,
      total,
      plan.partSize,
      partCount,
      uploadId,
      await sha256(uploadToken),
      now,
      event,
      id,
      now,
      plan.spareStarts,
      size,
    ),
    sql(
      `INSERT INTO usage (id, at, type, request_id, bytes)
       SELECT last_event, ?, 'upload_started', request_id, body_size FROM files
       WHERE id = ? AND last_event = ?`,
      now,
      fileId,
      event,
    ),
  ]);
  if (!inserted?.length) {
    await deps.storage.abortUpload(key, uploadId);
    const again = await findRequest(deps.db, id);
    notExpired(again.expires_at, now);
    if (again.closed_at !== null) throw refuse(409, "closed");
    await checkRoom(deps, again, size);
    throw refuse(409, "too-many-files");
  }
  return json(201, {
    fileId,
    uploadToken: toBase64url(uploadToken),
    partSize: plan.partSize,
    partCount,
    bodySize: total,
    partUrlsPerCall: plan.partUrlsPerCall,
    partUrlSeconds: plan.partUrlSeconds,
  } satisfies FileStarted);
}

/** True when no file of this request has come with this delivery id yet. */
async function newDelivery(
  db: Sql,
  requestId: string,
  deliveryId: string,
): Promise<boolean> {
  const [found] = await rows(
    db,
    sql(
      `SELECT count(*) AS files FROM files WHERE request_id = ? AND delivery_id = ?`,
      requestId,
      deliveryId,
    ),
  );
  return Number(found?.["files"] ?? 0) === 0;
}

/** The sender's file, after its upload token, while it can still receive parts. */
async function uploadingFile(
  deps: Deps,
  id: string,
  token: unknown,
  now: number,
): Promise<FileRow> {
  const file = await findFile(deps.db, id);
  await checkToken(token, file.upload_token_hash);
  notExpired(file.link_expires_at, now);
  if (file.closed_at !== null) throw refuse(409, "closed");
  if (file.state !== "uploading") throw refuse(409, "not-uploading");
  return file;
}

const ACTIVE_NOTED_EVERY = 5 * 60 * 1000;

async function partUrls(
  request: Request,
  deps: Deps,
  id: string,
): Promise<Response> {
  const body = await readBody(request, ["uploadToken", "first", "count"]);
  const now = deps.now();
  const file = await uploadingFile(deps, id, body["uploadToken"], now);
  const first = integer(body["first"], 1, file.part_count);
  const count = integer(body["count"], 1, deps.plan.partUrlsPerCall);
  if (first + count - 1 > file.part_count) throw badRequest();
  const seconds = urlSeconds(
    deps.plan.partUrlSeconds,
    file.link_expires_at,
    now,
  );
  // Its sender is still here: noted now and then, not at every call, as each note is a write.
  if (now - (file.active_at ?? 0) > ACTIVE_NOTED_EVERY)
    await deps.db.batch([
      sql(
        `UPDATE files SET active_at = ? WHERE id = ? AND state = 'uploading'`,
        now,
        id,
      ),
    ]);
  const key = objectKey(file.request_id, file.id);
  const urls: string[] = [];
  for (let part = first; part < first + count; part++) {
    urls.push(
      await deps.storage.partUrl(
        key,
        file.upload_id,
        part,
        partLength(file, part),
        seconds,
      ),
    );
  }
  return json(200, { urls } satisfies PartUrls);
}

async function completeFile(
  request: Request,
  deps: Deps,
  id: string,
): Promise<Response> {
  const body = await readBody(request, ["uploadToken", "etags", "card"]);
  const card = bytesField(body["card"]);
  if (
    card.length > CARD_MAX ||
    !equal(card.subarray(0, AGE_MAGIC.length), AGE_MAGIC)
  )
    throw badRequest();
  const etags = body["etags"];
  if (
    !Array.isArray(etags) ||
    !etags.every((etag) => typeof etag === "string" && ETAG.test(etag))
  )
    throw badRequest();
  const now = deps.now();
  const file = await uploadingFile(deps, id, body["uploadToken"], now);
  if (etags.length !== file.part_count) throw badRequest();

  const key = objectKey(file.request_id, file.id);
  const finished = await deps.storage.finishUpload(
    key,
    file.upload_id,
    etags as string[],
  );
  // Asked twice, as after an answer lost on its way back, a bucket may say it knows no such upload:
  // the object is there if the first time worked.
  const stored = await deps.storage.size(key);
  if (!finished && stored === undefined) throw refuse(409, "upload-incomplete");
  // The bucket checks each part's length; this checks the whole (L7).
  if (stored !== file.body_size) {
    await giveUp(deps, id);
    throw refuse(409, "size-mismatch");
  }
  const event = newId();
  const [updated] = await deps.db.batch([
    sql(
      // A share's file is kept only until the share must be finished, which then sets its time.
      `UPDATE files SET state = 'complete', card = ?, last_event = ?, arrived_at = ?,
                        expires_at = (SELECT CASE WHEN manage_token_hash IS NULL THEN ? + keep_for
                                                  ELSE expires_at END
                                      FROM requests WHERE id = files.request_id)
       WHERE id = ? AND state = 'uploading'
         AND request_id IN (SELECT id FROM requests
                            WHERE deleted_at IS NULL AND closed_at IS NULL AND expires_at > ?)
       RETURNING id`,
      card,
      event,
      now,
      now,
      id,
      now,
    ),
    sql(
      `INSERT INTO usage (id, at, type, request_id, bytes)
       SELECT last_event, ?, 'upload_completed', request_id, body_size FROM files
       WHERE id = ? AND last_event = ?`,
      now,
      id,
      event,
    ),
    arrivedStatement(id, event, now),
  ]);
  if (!updated?.length) {
    // Another call may have completed the same file first: its object stays.
    const [other] = await rows(
      deps.db,
      sql(`SELECT state FROM files WHERE id = ?`, id),
    );
    if (other?.["state"] === "complete") return done();
    await deps.storage.remove(key);
    throw refuse(409, "not-uploading");
  }
  return done();
}

/** Ends an upload, which frees its place, then removes whatever the bucket holds of it, finished or not.
 * Marked first, so a file completed at the same moment keeps its object. */
async function giveUp(deps: Deps, id: string): Promise<void> {
  await deps.db.batch([
    sql(
      `UPDATE files SET state = 'aborted' WHERE id = ? AND state = 'uploading'`,
      id,
    ),
  ]);
  await removeObjects(deps, notGone(1, "AND id = ?", id));
}

/** The sender gives up on a file, which frees its place. */
async function abortFile(
  request: Request,
  deps: Deps,
  id: string,
): Promise<Response> {
  const body = await readBody(request, ["uploadToken"]);
  const file = await findFile(deps.db, id);
  await checkToken(body["uploadToken"], file.upload_token_hash);
  if (file.state === "uploading") await giveUp(deps, id);
  return done();
}

// ---- Reports ----

/** Those of child sexual abuse are counted apart, so reports of anything else cannot keep one out. */
const REPORTS_PER_REQUEST = 50;
/** A report says what happened in at least this many characters (D50). */
const REPORT_DETAILS_MIN = 15;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,189}$/;

/** A string of at most `max` UTF-8 bytes. */
function text(value: unknown, max: number): string {
  if (typeof value !== "string" || utf8(value).length > max) throw badRequest();
  return value;
}

/**
 * A report of abuse of a request (THREAT-MODEL.md, "Abuse"; D41), stored and emailed to the operator. What
 * else it does is the plan's (D73), and the answer is the same whatever that is. The request may have ended or been deleted, but must have existed: made-up ids are refused. Nothing here can
 * be checked against the request's note, which the server cannot read.
 */
async function reportRequest(
  request: Request,
  deps: Deps,
  id: string,
): Promise<Response> {
  const body = await readBody(
    request,
    ["reason", "details", "email", "name", "message"],
    ["check"],
  );
  const reason = body["reason"];
  if (!isReason(reason)) throw badRequest();
  const email = text(body["email"], 254);
  if (email !== "" && !EMAIL.test(email)) throw badRequest();
  const details = text(body["details"], 4000);
  if (Array.from(details.trim()).length < REPORT_DETAILS_MIN)
    throw badRequest();
  const name = text(body["name"], 400);
  const message = text(body["message"], 4000);
  const [found] = await rows(
    deps.db,
    sql(
      `SELECT (SELECT count(*) FROM requests WHERE id = ?) AS known,
              (SELECT count(*) FROM reports WHERE request_id = ? AND (reason = ?) = ?) AS reports`,
      id,
      id,
      CHILD_ABUSE,
      reason === CHILD_ABUSE ? 1 : 0,
    ),
  );
  if (Number(found?.["known"] ?? 0) === 0) throw refuse(404, "not-found");
  if (Number(found?.["reports"] ?? 0) >= REPORTS_PER_REQUEST)
    throw refuse(429, "too-many-reports");
  await checkHuman(deps, body["check"]);
  const now = deps.now();
  const { plan } = deps;
  const report = {
    id: newId(),
    at: now,
    requestId: id,
    reason,
    details,
    email,
    name,
    message,
  };
  const results = await deps.db.batch([
    sql(
      `INSERT INTO reports (id, at, request_id, reason, details, email, name, message)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      report.id,
      report.at,
      id,
      reason,
      details,
      email,
      name,
      message,
    ),
    ...(reason === CHILD_ABUSE && plan.holdReported
      ? lockStatements(id, now, now + plan.holdDays * DAY)
      : []),
    ...(reason !== CHILD_ABUSE && plan.takedownAfterSeconds > 0
      ? [takeDownAtStatement(id, now + plan.takedownAfterSeconds * 1000)]
      : []),
    statusStatement(id),
  ]);
  await mailReport(deps, host(request), report, results.at(-1)?.[0] ?? {});
  return done();
}

// ---- Routing ----

type Handler = (request: Request, deps: Deps, id: string) => Promise<Response>;

const ID = "([A-Za-z0-9_-]{22})";
const routes: readonly (readonly [string, RegExp, Handler])[] = [
  ["POST", /^\/api\/requests$/, createRequest],
  ["POST", /^\/api\/shares$/, createShare],
  ["GET", new RegExp(`^/api/requests/${ID}$`), getRequest],
  ["POST", new RegExp(`^/api/requests/${ID}/files$`), createFile],
  ["POST", new RegExp(`^/api/requests/${ID}/list$`), listFiles],
  ["POST", new RegExp(`^/api/requests/${ID}/close$`), closeRequest],
  ["POST", new RegExp(`^/api/requests/${ID}/finish$`), finishShare],
  ["POST", new RegExp(`^/api/requests/${ID}/delete$`), deleteRequest],
  ["POST", new RegExp(`^/api/requests/${ID}/remove$`), removeFiles],
  ["POST", new RegExp(`^/api/requests/${ID}/report$`), reportRequest],
  ["POST", new RegExp(`^/api/requests/${ID}/email$`), askForEmail],
  ["POST", new RegExp(`^/api/requests/${ID}/email/answer$`), answerEmail],
  ["POST", new RegExp(`^/api/files/${ID}/parts$`), partUrls],
  ["POST", new RegExp(`^/api/files/${ID}/complete$`), completeFile],
  ["POST", new RegExp(`^/api/files/${ID}/abort$`), abortFile],
  ["POST", new RegExp(`^/api/files/${ID}/download$`), downloadFile],
];

/** Calls counted under their own per-visitor limit as well as "api". */
const KINDS = new Map<Handler, RateKind>([
  [createRequest, "ask"],
  [createShare, "ask"],
  [createFile, "file"],
  [reportRequest, "report"],
  [askForEmail, "ask"],
]);

async function allowed(deps: Deps, kind: RateKind): Promise<boolean> {
  return (
    deps.visitor === undefined ||
    deps.limiter === undefined ||
    deps.limiter.allow(kind, deps.visitor)
  );
}

/** Answers one API call. `visitor` is the caller's address, for per-visitor limits (rate.ts). */
export async function handle(
  request: Request,
  deps: Deps,
  visitor?: string,
): Promise<Response> {
  try {
    const { pathname } = new URL(request.url);
    const call: Deps =
      visitor === undefined ? deps : { ...deps, visitor: oneVisitor(visitor) };
    if (!(await allowed(call, "api"))) throw refuse(429, "too-many-tries");
    for (const [method, path, run] of routes) {
      const match = path.exec(pathname);
      if (!match) continue;
      if (request.method !== method) throw refuse(405, "method-not-allowed");
      const id = match[1] ?? "";
      if (id !== "" && !isId(id)) throw refuse(404, "not-found");
      const kind = KINDS.get(run);
      if (kind !== undefined && !(await allowed(call, kind)))
        throw refuse(429, "too-many-tries");
      return await run(request, call, id);
    }
    throw refuse(404, "not-found");
  } catch (error) {
    if (error instanceof Refusal)
      return json(error.status, { error: error.code } satisfies Refused);
    deps.onError?.(error);
    if (error instanceof StorageError)
      return json(503, { error: "storage-unavailable" } satisfies Refused);
    return json(500, { error: "server-error" } satisfies Refused);
  }
}
