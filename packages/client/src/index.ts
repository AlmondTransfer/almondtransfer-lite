// The app's side of the API (ARCHITECTURE.md, "API"): what the requester's and the sender's browsers do,
// with the format code (FORMAT.md). Keys derived here are zeroed when done (FORMAT.md section 6), except
// the identity, which typage takes as a string.
import {
  bodySize,
  decryptBody,
  encryptBody,
  fromBase64url,
  newManageToken,
  newSecret,
  openCard,
  openNote,
  ownerTokenHash,
  PASSWORD_MIN,
  passwordLength,
  passwordRoot,
  recipientOf,
  requesterKeys,
  sealCard,
  sealNote,
  senderKeys,
  toBase64url,
  type Card,
  type Note,
} from "@almondtransfer-lite/crypto";
import type { Reason } from "@almondtransfer-lite/server/reasons";
import type {
  DownloadIssued,
  EmailAsked,
  FileList,
  FileStarted,
  PartUrls,
  RequestCreated,
  RequestForSender,
  ShareFinished,
} from "@almondtransfer-lite/server/replies";

/** Where the API is, and how to reach it. In the app, `base` is "" (the page's own origin). */
export interface Api {
  readonly base: string;
  readonly fetch: typeof fetch;
}

export const apiAt = (base: string): Api => ({
  base,
  fetch: (input, init) => fetch(input, init),
});

/** A failure with a short code, such as the API's refusal codes, "network" or "link-mismatch". */
export class ClientError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = "ClientError";
    this.code = code;
  }
}

async function call(
  api: Api,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<unknown> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { "content-type": "application/json" };
    init.body = JSON.stringify(body);
  }
  let response: Response;
  try {
    response = await api.fetch(api.base + path, init);
  } catch {
    throw new ClientError("network");
  }
  const reply: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const code =
      typeof reply === "object" && reply !== null && "error" in reply
        ? String(reply.error)
        : `http-${String(response.status)}`;
    throw new ClientError(code);
  }
  return reply;
}

const b64 = toBase64url;

// ---- The requester ----

export interface RequestChoices {
  name: string;
  message: string;
  /** Each of these must be one of the plan's choices (PRODUCT.md). */
  expiresIn: number;
  maxBytes: number;
  maxFiles: number;
  downloadsPerFile: number;
  /** Optional (FORMAT.md section 1a): at least PASSWORD_MIN characters. */
  password?: string;
}

export interface CreatedRequest {
  requestId: string;
  /** The private link's secret. */
  secret: Uint8Array;
  /** The root of the requester's keys: the secret's copy, or with a password both together. */
  root: Uint8Array;
  password: boolean;
  /** The request link's key. */
  linkKey: Uint8Array;
  expiresAt: number;
  /** This instance can email the owner when files arrive. */
  emails: boolean;
}

/** The keys of a new request or share, and what the server is given of them. */
async function newKeys(
  choices: Pick<RequestChoices, "name" | "message" | "password">,
) {
  const { password } = choices;
  if (password !== undefined && passwordLength(password) < PASSWORD_MIN)
    throw new ClientError("password-too-short");
  const secret = newSecret();
  const root =
    password === undefined
      ? secret.slice()
      : await passwordRoot(secret, password);
  const { identity, ownerToken, linkKey } = requesterKeys(root);
  const recipient = await recipientOf(identity);
  const { noteKey, uploadKey } = senderKeys(linkKey);
  const sealedNote = sealNote(
    { name: choices.name, message: choices.message },
    noteKey,
    recipient,
  );
  noteKey.fill(0);
  const hash = ownerTokenHash(ownerToken);
  ownerToken.fill(0);
  return {
    secret,
    root,
    password: password !== undefined,
    linkKey,
    uploadKey,
    body: {
      recipient,
      ownerTokenHash: b64(hash),
      sealedNote: b64(sealedNote),
    },
  };
}

/** `check`: the bot check's token, on an instance that has the check (D54). */
export async function createRequest(
  api: Api,
  choices: RequestChoices,
  check?: string,
): Promise<CreatedRequest> {
  const { secret, root, password, linkKey, uploadKey, body } =
    await newKeys(choices);
  uploadKey.fill(0);
  const reply = (await call(api, "POST", "/api/requests", {
    ...body,
    expiresIn: choices.expiresIn,
    maxBytes: choices.maxBytes,
    maxFiles: choices.maxFiles,
    downloadsPerFile: choices.downloadsPerFile,
    ...(check !== undefined && { check }),
  })) as RequestCreated;
  return {
    requestId: reply.requestId,
    secret,
    root,
    password,
    linkKey,
    expiresAt: reply.expiresAt,
    emails: reply.emails,
  };
}

// ---- Sharing (D71; FORMAT.md section 1b) ----

export type ShareChoices = Pick<
  RequestChoices,
  "name" | "message" | "expiresIn" | "downloadsPerFile" | "password"
>;

export interface CreatedShare {
  /** What sendFile needs to add files to it. */
  to: SendTo;
  /** The share link's secret. */
  secret: Uint8Array;
  /** The root of its keys: the secret's copy, or with a password both together. */
  root: Uint8Array;
  password: boolean;
  /** Adds and deletes its files. The link does not hold it, and only this browser has it. */
  manageToken: Uint8Array;
}

/** Starts a share: add files with sendFile and its manage token, then call finishShare. */
export async function createShare(
  api: Api,
  choices: ShareChoices,
  check?: string,
): Promise<CreatedShare> {
  const { secret, root, password, linkKey, uploadKey, body } =
    await newKeys(choices);
  linkKey.fill(0);
  const manageToken = newManageToken();
  const reply = (await call(api, "POST", "/api/shares", {
    ...body,
    manageTokenHash: b64(ownerTokenHash(manageToken)),
    expiresIn: choices.expiresIn,
    downloadsPerFile: choices.downloadsPerFile,
    ...(check !== undefined && { check }),
  })) as RequestCreated;
  return {
    to: {
      requestId: reply.requestId,
      recipient: body.recipient,
      uploadKey,
    },
    secret,
    root,
    password,
    manageToken,
  };
}

/** Ends a share's uploads and starts its time. Returns when its link stops. */
export async function finishShare(
  api: Api,
  requestId: string,
  manageToken: Uint8Array,
): Promise<number> {
  const reply = (await call(api, "POST", `/api/requests/${requestId}/finish`, {
    manageToken: b64(manageToken),
  })) as ShareFinished;
  return reply.expiresAt;
}

/** Deletes some of a share's files now. */
export async function removeShared(
  api: Api,
  requestId: string,
  manageToken: Uint8Array,
  fileIds: readonly string[],
) {
  await call(api, "POST", `/api/requests/${requestId}/remove`, {
    manageToken: b64(manageToken),
    fileIds,
  });
}

export async function deleteShare(
  api: Api,
  requestId: string,
  manageToken: Uint8Array,
) {
  await call(api, "POST", `/api/requests/${requestId}/delete`, {
    manageToken: b64(manageToken),
  });
}

/** FORMAT.md section 2. `origin` is like https://almondtransfer.app. */
export const requestLink = (
  origin: string,
  requestId: string,
  linkKey: Uint8Array,
) => `${origin}/r/${requestId}#${b64(linkKey)}`;
/** A private link with a password marks it with "p." (FORMAT.md sections 1a and 2). */
const PASSWORD_MARK = "p.";
export const privateLink = (
  origin: string,
  requestId: string,
  secret: Uint8Array,
  password: boolean,
) => `${origin}/o/${requestId}#${password ? PASSWORD_MARK : ""}${b64(secret)}`;

/** A share's link holds its secret as a private link does: whoever has it can open the files, and only
 * that (FORMAT.md section 1b). */
export const shareLink = (
  origin: string,
  requestId: string,
  secret: Uint8Array,
  password: boolean,
) => `${origin}/s/${requestId}#${password ? PASSWORD_MARK : ""}${b64(secret)}`;

/** A private link's or a share link's fragment, without its "#". Throws unless it holds exactly a 32-byte secret. */
export function readPrivateFragment(fragment: string): {
  secret: Uint8Array;
  password: boolean;
} {
  const password = fragment.startsWith(PASSWORD_MARK);
  const secret = fromBase64url(
    password ? fragment.slice(PASSWORD_MARK.length) : fragment,
    32,
  );
  return { secret, password };
}

export interface ReceivedFile {
  fileId: string;
  /** Files sent together share it. */
  deliveryId: string;
  arrivedAt: number;
  /** When the file is deleted. */
  expiresAt: number;
  bodySize: number;
  /** Downloads issued so far. */
  downloads: number;
  /** null: no limit. */
  downloadsLeft: number | null;
  /** The opened card: name, folder, type, size, and the body's header hash. */
  card: Card;
}

export interface Received {
  files: ReceivedFile[];
  /** Files whose card failed its check: not listed (FORMAT.md section 4, step 2). */
  failed: number;
  /** When the link stops taking files; a share's, when it stops. */
  expiresAt: number;
  closed: boolean;
  /** True for a share. */
  share: boolean;
}

/** The private link's token, for one call. */
async function withOwnerToken<T>(
  root: Uint8Array,
  run: (ownerToken: string) => Promise<T>,
): Promise<T> {
  const { ownerToken, linkKey } = requesterKeys(root);
  linkKey.fill(0);
  try {
    return await run(b64(ownerToken));
  } finally {
    ownerToken.fill(0);
  }
}

export async function listFiles(
  api: Api,
  requestId: string,
  root: Uint8Array,
): Promise<Received> {
  const reply = (await withOwnerToken(root, (ownerToken) =>
    call(api, "POST", `/api/requests/${requestId}/list`, { ownerToken }),
  )) as FileList;
  const { identity, ownerToken, linkKey } = requesterKeys(root);
  ownerToken.fill(0);
  const { noteKey, uploadKey } = senderKeys(linkKey);
  noteKey.fill(0);
  linkKey.fill(0);
  try {
    const files: ReceivedFile[] = [];
    let failed = 0;
    for (const file of reply.files) {
      try {
        const card = await openCard(
          fromBase64url(file.card),
          identity,
          uploadKey,
        );
        files.push({
          fileId: file.fileId,
          deliveryId: file.deliveryId,
          arrivedAt: file.arrivedAt,
          expiresAt: file.expiresAt,
          bodySize: file.bodySize,
          downloads: file.downloads,
          downloadsLeft: file.downloadsLeft,
          card,
        });
      } catch {
        failed++;
      }
    }
    return {
      files,
      failed,
      expiresAt: reply.expiresAt,
      closed: reply.closed,
      share: reply.share,
    };
  } finally {
    uploadKey.fill(0);
  }
}

/**
 * The file's bytes, decrypted as they arrive. The stream errors if anything is wrong, possibly after
 * some bytes: whoever saves it must discard everything written when it errors (FORMAT.md section 4).
 */
export async function downloadFile(
  api: Api,
  file: ReceivedFile,
  root: Uint8Array,
): Promise<ReadableStream<Uint8Array>> {
  const reply = (await withOwnerToken(root, (ownerToken) =>
    call(api, "POST", `/api/files/${file.fileId}/download`, { ownerToken }),
  )) as DownloadIssued;
  let response: Response;
  try {
    response = await api.fetch(reply.url);
  } catch {
    throw new ClientError("network");
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new ClientError("download-failed");
  }
  const { identity, ownerToken, linkKey } = requesterKeys(root);
  ownerToken.fill(0);
  linkKey.fill(0);
  return decryptBody(response.body, identity, file.card);
}

/** Deletes the files now, from the bucket too. */
export async function removeFiles(
  api: Api,
  requestId: string,
  root: Uint8Array,
  fileIds: readonly string[],
) {
  await withOwnerToken(root, (ownerToken) =>
    call(api, "POST", `/api/requests/${requestId}/remove`, {
      ownerToken,
      fileIds,
    }),
  );
}

export async function closeRequest(
  api: Api,
  requestId: string,
  root: Uint8Array,
) {
  await withOwnerToken(root, (ownerToken) =>
    call(api, "POST", `/api/requests/${requestId}/close`, { ownerToken }),
  );
}

export async function deleteRequest(
  api: Api,
  requestId: string,
  root: Uint8Array,
) {
  await withOwnerToken(root, (ownerToken) =>
    call(api, "POST", `/api/requests/${requestId}/delete`, { ownerToken }),
  );
}

/** Asks for an email when files arrive (D75). True if `email` was confirmed already; otherwise a first
 * email is on its way to it, whose link confirms it. */
export async function askForEmail(
  api: Api,
  requestId: string,
  root: Uint8Array,
  email: string,
): Promise<boolean> {
  const reply = await withOwnerToken(root, (ownerToken) =>
    call(api, "POST", `/api/requests/${requestId}/email`, {
      ownerToken,
      email,
    }),
  );
  return (reply as EmailAsked).confirmed;
}

export type EmailAnswer = "on" | "off";

/** Turns those emails on, or stops them, with the token from an email's link. */
export async function answerEmail(
  api: Api,
  requestId: string,
  token: string,
  answer: EmailAnswer,
) {
  await call(api, "POST", `/api/requests/${requestId}/email/answer`, {
    token,
    on: answer === "on",
  });
}

export interface Report {
  reason: Reason;
  details: string;
  /** The reporter's, for a reply; "" for none. */
  email: string;
  /** The request's name and message as this browser read them; "" when it could not. */
  name: string;
  message: string;
}

/** Reports abuse of a request. It sends no key: only the request's id and what the reporter wrote. */
export async function reportRequest(
  api: Api,
  requestId: string,
  report: Report,
  check?: string,
) {
  await call(api, "POST", `/api/requests/${requestId}/report`, {
    ...report,
    ...(check !== undefined && { check }),
  });
}

// ---- The sender ----

/** Where files go: a request, or a share being made. */
export interface SendTo {
  requestId: string;
  recipient: string;
  /** For the cards of the files sent. */
  uploadKey: Uint8Array;
}

export interface OpenedRequest extends SendTo {
  note: Note;
  expiresAt: number;
  open: boolean;
  /** True for a share: it takes files from its maker only. */
  share: boolean;
  filesLeft: number;
  bytesLeft: number;
  limits: RequestForSender["limits"];
}

/**
 * Reads a request with its link's key, and checks that the server handed over the requester's real
 * public key: the note opens only with it (FORMAT.md section 3, C4). Refuses with "link-mismatch".
 */
export async function openRequest(
  api: Api,
  requestId: string,
  linkKey: Uint8Array,
): Promise<OpenedRequest> {
  const reply = (await call(
    api,
    "GET",
    `/api/requests/${requestId}`,
  )) as RequestForSender;
  const format: number = reply.format; // a newer server may answer in a format this code cannot read
  if (format !== 1) throw new ClientError("unknown-format");
  const { noteKey, uploadKey } = senderKeys(linkKey);
  let note: Note;
  try {
    note = openNote(fromBase64url(reply.sealedNote), noteKey, reply.recipient);
  } catch {
    uploadKey.fill(0);
    throw new ClientError("link-mismatch");
  } finally {
    noteKey.fill(0);
  }
  return {
    requestId,
    recipient: reply.recipient,
    note,
    expiresAt: reply.expiresAt,
    open: reply.open,
    share: reply.share,
    filesLeft: reply.filesLeft,
    bytesLeft: reply.bytesLeft,
    limits: reply.limits,
    uploadKey,
  };
}

/** What sendFile reads: a File, or anything shaped like one. */
export interface FileLike {
  readonly name: string;
  readonly type: string;
  readonly size: number;
  stream(): ReadableStream<Uint8Array>;
}

/** A random id for the files a sender sends together. */
export const newDeliveryId = (): string =>
  b64(crypto.getRandomValues(new Uint8Array(16)));

export interface SendOptions {
  /** From newDeliveryId: the same for every file sent together. */
  deliveryId: string;
  /** The bot check's token, for the first file of a delivery on an instance with the check (D54). */
  check?: string;
  /** A share's, whose files only its maker may add. */
  manageToken?: Uint8Array;
  /** The folders the file was in, joined with "/"; "" for a file chosen on its own. */
  path: string;
  /** Called when sending starts and as each part arrives, with byte counts of the encrypted file. */
  onProgress?: (progress: SendProgress) => void;
  /** Stops the upload; sendFile then fails with "stopped". */
  signal?: AbortSignal;
}

export interface SendProgress {
  /** Bytes the bucket has confirmed. */
  uploaded: number;
  total: number;
}

const ATTEMPTS = 3;
const RETRY_DELAYS = [1000, 3000];

/** The card's fields for a file, refused here rather than after the upload if they break its rules. */
async function cardInfo(request: SendTo, file: FileLike, path: string) {
  const info = { name: file.name, path, type: file.type, size: file.size };
  try {
    await sealCard(
      info,
      new Uint8Array(0),
      request.uploadKey,
      request.recipient,
    );
  } catch {
    throw new ClientError("bad-name");
  }
  return info;
}

/**
 * Encrypts and uploads one file, a part at a time from one reused buffer, so memory stays near one
 * part whatever the file's size (L4). Each part is tried up to 3 times. On failure the upload is aborted,
 * which frees its place in the request.
 */
export async function sendFile(
  api: Api,
  request: SendTo,
  file: FileLike,
  options: SendOptions,
): Promise<void> {
  const { onProgress, signal } = options;
  const stopped = () => {
    if (signal?.aborted) throw new ClientError("stopped");
  };
  stopped();
  const info = await cardInfo(request, file, options.path);
  const started = (await call(
    api,
    "POST",
    `/api/requests/${request.requestId}/files`,
    {
      size: file.size,
      deliveryId: options.deliveryId,
      ...(options.check !== undefined && { check: options.check }),
      ...(options.manageToken !== undefined && {
        manageToken: b64(options.manageToken),
      }),
    },
  )) as FileStarted;
  const { fileId, uploadToken, partSize, partCount } = started;
  try {
    if (started.bodySize !== bodySize(file.size))
      throw new ClientError("server-mismatch");
    const { ciphertext, header } = await encryptBody(
      file.stream(),
      request.recipient,
    );

    const etags: string[] = [];
    let urls: string[] = [];
    let urlsAt = 0;
    const freshFor = (started.partUrlSeconds * 1000) / 2;
    async function partUrl(part: number): Promise<string> {
      if (urls.length === 0 || Date.now() - urlsAt > freshFor) {
        const count = Math.min(started.partUrlsPerCall, partCount - part + 1);
        urls = (
          (await call(api, "POST", `/api/files/${fileId}/parts`, {
            uploadToken,
            first: part,
            count,
          })) as PartUrls
        ).urls;
        urlsAt = Date.now();
      }
      const url = urls.shift();
      if (url === undefined) throw new ClientError("no-part-url");
      return url;
    }

    const buffer = new Uint8Array(partSize);
    let filled = 0;
    let sent = 0;
    const report = () =>
      onProgress?.({ uploaded: sent, total: started.bodySize });
    async function upload(): Promise<void> {
      const part = etags.length + 1;
      const expected =
        part < partCount
          ? partSize
          : started.bodySize - (partCount - 1) * partSize;
      // A file that changed while being read, or a stream longer or shorter than its size.
      if (part > partCount || filled !== expected)
        throw new ClientError("size-mismatch");
      for (let attempt = 1; ; attempt++) {
        stopped();
        let response: Response | undefined;
        try {
          const init: RequestInit = {
            method: "PUT",
            body: buffer.subarray(0, filled),
          };
          if (signal) init.signal = signal;
          response = await api.fetch(await partUrl(part), init);
          await response.body?.cancel();
        } catch (error) {
          if (error instanceof ClientError) throw error;
          stopped();
        }
        if (response?.ok) {
          // The bucket's CORS rule must expose ETag (ARCHITECTURE.md, "Upload path").
          const etag = response.headers.get("etag");
          if (!etag) throw new ClientError("etag-unreadable");
          etags.push(etag);
          sent += filled;
          filled = 0;
          report();
          return;
        }
        // A network failure, the bucket's error, or a URL that expired (403): retry with a fresh URL.
        const retryable =
          !response || response.status >= 500 || response.status === 403;
        if (!retryable || attempt === ATTEMPTS)
          throw new ClientError("part-upload-failed");
        urls = [];
        await new Promise((resolve) =>
          setTimeout(resolve, RETRY_DELAYS[attempt - 1]),
        );
      }
    }

    const reader = ciphertext.getReader();
    report();
    for (;;) {
      stopped();
      const { done, value } = await reader.read();
      if (done) break;
      for (let offset = 0; offset < value.length;) {
        const take = Math.min(partSize - filled, value.length - offset);
        buffer.set(value.subarray(offset, offset + take), filled);
        filled += take;
        offset += take;
        if (filled === partSize) await upload();
      }
    }
    if (filled > 0) await upload();
    if (etags.length !== partCount) throw new ClientError("size-mismatch");

    stopped();
    const card = await sealCard(
      info,
      await header,
      request.uploadKey,
      request.recipient,
    );
    await call(api, "POST", `/api/files/${fileId}/complete`, {
      uploadToken,
      etags,
      card: b64(card),
    });
  } catch (error) {
    await call(api, "POST", `/api/files/${fileId}/abort`, {
      uploadToken,
    }).catch(() => undefined);
    throw signal?.aborted ? new ClientError("stopped") : error;
  }
}

export { zipStream, type ZipEntry } from "./zip.ts";
