// Test helpers: a server on a fresh in-memory database and the throwaway Garage bucket that
// scripts/test-unit.ts starts, with a clock the tests can move. The requester and sender use the real
// format code, so the server sees what real clients send.
//
// The database is node:sqlite, or with SQL_BACKEND=d1 a D1 database in a local Workers runtime, set up
// by wrangler's own migrations: scripts/test-unit.ts runs the API tests on both.
import assert from "node:assert/strict";
import { after } from "node:test";
import { AwsClient } from "aws4fetch";
import { createTestHarness, type TestHarness } from "wrangler";
import {
  encryptBody,
  newManageToken,
  newSecret,
  ownerTokenHash,
  recipientOf,
  requesterKeys,
  sealCard,
  sealNote,
  senderKeys,
  toBase64url,
} from "@almondtransfer-lite/crypto";
import { handle, type Deps } from "../src/api.ts";
import { defaultPlan, type Plan } from "../src/plan.ts";
import type {
  DownloadIssued,
  EmailAsked,
  FileList,
  FileStarted,
  PartUrls,
  Refused,
  RequestCreated,
  RequestForSender,
} from "../src/replies.ts";
import { d1Sql, type D1Database } from "../src/d1.ts";
import type { Sql } from "../src/sql.ts";
import { openSqlite } from "../src/sqlite.ts";
import { s3Storage, type S3Config } from "../src/storage.ts";
import { xmlValues } from "../src/xml.ts";

export function s3Config(): S3Config {
  const read = (name: string) => {
    const value = process.env[name];
    if (!value)
      throw new Error(`${name} is not set: run the tests with pnpm test:unit`);
    return value;
  };
  return {
    endpoint: read("S3_ENDPOINT"),
    region: read("S3_REGION"),
    bucket: read("S3_BUCKET"),
    accessKeyId: read("S3_ACCESS_KEY_ID"),
    secretAccessKey: read("S3_SECRET_ACCESS_KEY"),
  };
}

export const backend = process.env["SQL_BACKEND"] ?? "sqlite";
if (backend !== "sqlite" && backend !== "d1")
  throw new Error(`SQL_BACKEND must be sqlite or d1, not ${backend}`);

// Each server gets its own D1 database, from a pool in one local Workers runtime.
const D1_POOL = 32;
let pool: TestHarness | undefined;
let pooled = 0;
after(async () => {
  await pool?.close();
});

function d1Database(): Sql {
  const binding = `DB${String(pooled++)}`;
  if (pooled > D1_POOL) throw new Error("helpers: the D1 pool is used up");
  pool ??= createTestHarness({
    root: new URL("../../../", import.meta.url).pathname,
    workers: [
      {
        config: {
          name: "d1-pool",
          main: "packages/server/src/worker.ts",
          compatibility_date: "2026-12-01",
          d1_databases: Array.from({ length: D1_POOL }, (_, index) => ({
            binding: `DB${String(index)}`,
            database_name: `pool-${String(index)}`,
            database_id: `00000000-0000-0000-0000-${String(index).padStart(12, "0")}`,
            migrations_dir: "packages/server/migrations",
          })),
        },
      },
    ],
  });
  const harness = pool;
  const ready = (async () => {
    await harness.listen();
    const worker = harness.getWorker<Record<string, D1Database>>();
    await worker.applyD1Migrations(binding);
    const database = (await worker.getEnv())[binding];
    assert.ok(database, binding);
    return d1Sql(database);
  })();
  ready.catch(() => undefined); // reported by the first batch that needs it
  return {
    batch: async (statements) => (await ready).batch(statements),
  };
}

/** Any reply's fields: each call's own type is in replies.ts. */
type AnyReply = Partial<
  RequestCreated &
    EmailAsked &
    RequestForSender &
    FileStarted &
    PartUrls &
    FileList &
    DownloadIssued &
    Refused & { ok: true }
>;

export interface Reply {
  status: number;
  body: AnyReply;
}

export function newServer(
  plan: Plan = defaultPlan,
  defaultHeaders: Record<string, string> = {},
  more: Pick<Deps, "alert" | "limiter" | "human" | "mail"> & { db?: Sql } = {},
) {
  let clock = Date.now();
  const { db: given, ...rest } = more;
  const db =
    given ?? (backend === "d1" ? d1Database() : openSqlite(":memory:"));
  const storage = s3Storage(s3Config());
  const errors: unknown[] = [];
  let visitor: string | undefined;
  const deps: Deps = {
    db,
    storage,
    plan,
    now: () => clock,
    onError: (error) => errors.push(error),
    ...rest,
  };
  return {
    deps,
    db,
    storage,
    errors,
    /** Makes the next calls come from this address (rate.ts); undefined: from none, as before. */
    from(address: string | undefined) {
      visitor = address;
    },
    /** Moves the server's clock; signed URLs still use the real time. */
    advance(milliseconds: number) {
      clock += milliseconds;
    },
    async call(
      method: string,
      path: string,
      body?: unknown,
      headers: Record<string, string> = {},
    ): Promise<Reply> {
      const init: RequestInit = {
        method,
        headers: { ...defaultHeaders, ...headers },
      };
      if (body !== undefined) {
        init.headers = {
          "content-type": "application/json",
          ...defaultHeaders,
          ...headers,
        };
        init.body = JSON.stringify(body);
      }
      const response = await handle(
        new Request(`https://almondtransfer.test${path}`, init),
        deps,
        visitor,
      );
      return {
        status: response.status,
        body: (await response.json()) as AnyReply,
      };
    },
  };
}
export type Server = ReturnType<typeof newServer>;

/** What the requester's browser makes: keys, the request card, and the API's create body. */
export async function newRequester(
  note = { name: "Q4 receipts", message: "Please send your files." },
) {
  const secret = newSecret();
  const keys = requesterKeys(secret);
  const recipient = await recipientOf(keys.identity);
  const sender = senderKeys(keys.linkKey);
  const sealedNote = sealNote(note, sender.noteKey, recipient);
  return {
    secret,
    ...keys,
    recipient,
    sender,
    sealedNote,
    ownerToken64: toBase64url(keys.ownerToken),
    createBody(choices: Record<string, unknown> = {}) {
      return {
        recipient,
        ownerTokenHash: toBase64url(ownerTokenHash(keys.ownerToken)),
        sealedNote: toBase64url(sealedNote),
        expiresIn: 3 * 24 * 60 * 60,
        maxBytes: 5 * 1024 ** 3,
        maxFiles: 50,
        downloadsPerFile: 5,
        ...choices,
      };
    },
  };
}
export type Requester = Awaited<ReturnType<typeof newRequester>>;

export async function createRequest(
  server: Server,
  requester: Requester,
  choices: Record<string, unknown> = {},
): Promise<string> {
  const reply = await server.call(
    "POST",
    "/api/requests",
    requester.createBody(choices),
  );
  assert.equal(reply.status, 201, JSON.stringify(reply.body));
  return reply.body.requestId as string;
}

/** What the sharer's browser makes: a requester's keys, a manage token, and the API's create body. */
export async function newSharer() {
  const requester = await newRequester({
    name: "Lease papers",
    message: "The signed copies are inside.",
  });
  const manageToken = newManageToken();
  const {
    recipient,
    ownerTokenHash: owner,
    sealedNote,
  } = requester.createBody();
  return {
    ...requester,
    manageToken64: toBase64url(manageToken),
    shareBody: (choices: Record<string, unknown> = {}) => ({
      recipient,
      ownerTokenHash: owner,
      manageTokenHash: toBase64url(ownerTokenHash(manageToken)),
      sealedNote,
      expiresIn: 24 * 60 * 60,
      downloadsPerFile: 5,
      ...choices,
    }),
  };
}
export type Sharer = Awaited<ReturnType<typeof newSharer>>;

export async function createShare(
  server: Server,
  sharer: Sharer,
  choices: Record<string, unknown> = {},
): Promise<string> {
  const reply = await server.call(
    "POST",
    "/api/shares",
    sharer.shareBody(choices),
  );
  assert.equal(reply.status, 201, JSON.stringify(reply.body));
  return reply.body.requestId as string;
}

function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

/** Encrypts `plaintext` as a sender would and returns the body and its card. */
export async function encryptFile(
  requester: Requester,
  plaintext: Uint8Array,
  name = "file.bin",
) {
  const { ciphertext, header } = await encryptBody(
    streamOf(plaintext),
    requester.recipient,
  );
  const body = new Uint8Array(await new Response(ciphertext).arrayBuffer());
  const card = await sealCard(
    {
      name,
      path: "",
      type: "application/octet-stream",
      size: plaintext.length,
    },
    await header,
    requester.sender.uploadKey,
    requester.recipient,
  );
  return { body, card };
}

/** PUTs each part of `body` to its URL, as the browser will, and returns the ETags. */
export async function putParts(
  urls: readonly string[],
  body: Uint8Array<ArrayBuffer>,
  partSize: number,
): Promise<string[]> {
  const etags: string[] = [];
  for (const [index, url] of urls.entries()) {
    const part = body.subarray(index * partSize, (index + 1) * partSize);
    const response = await fetch(url, { method: "PUT", body: part });
    assert.equal(response.status, 200, await response.text());
    etags.push(response.headers.get("etag") ?? "");
  }
  return etags;
}

/** Starts a file, uploads every part and completes it. Returns the ids and the replies. */
export async function sendFile(
  server: Server,
  requestId: string,
  requester: Requester,
  plaintext: Uint8Array,
  name = "file.bin",
  deliveryId = delivery(),
  /** A share's manage token, as base64url. */
  manageToken?: string,
) {
  const { body, card } = await encryptFile(requester, plaintext, name);
  const started = await server.call(
    "POST",
    `/api/requests/${requestId}/files`,
    {
      size: plaintext.length,
      deliveryId,
      ...(manageToken !== undefined && { manageToken }),
    },
  );
  assert.equal(started.status, 201, JSON.stringify(started.body));
  const { fileId, uploadToken, partSize, partCount } = started.body as {
    fileId: string;
    uploadToken: string;
    partSize: number;
    partCount: number;
  };
  const urls: string[] = [];
  for (
    let first = 1;
    first <= partCount;
    first += server.deps.plan.partUrlsPerCall
  ) {
    const count = Math.min(
      server.deps.plan.partUrlsPerCall,
      partCount - first + 1,
    );
    const reply = await server.call("POST", `/api/files/${fileId}/parts`, {
      uploadToken,
      first,
      count,
    });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    urls.push(...(reply.body.urls as string[]));
  }
  const etags = await putParts(urls, body, partSize);
  const completed = await server.call("POST", `/api/files/${fileId}/complete`, {
    uploadToken,
    etags,
    card: toBase64url(card),
  });
  assert.equal(completed.status, 200, JSON.stringify(completed.body));
  return { fileId, uploadToken, body, card };
}

/** A sender's id for files sent together. */
export const delivery = () => toBase64url(randomBytes(16));

export function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(length);
  for (let offset = 0; offset < length; offset += 65536)
    crypto.getRandomValues(
      out.subarray(offset, Math.min(offset + 65536, length)),
    );
  return out;
}

/** The keys of the unfinished multipart uploads under `prefix`. */
export async function uploadsUnder(prefix: string): Promise<string[]> {
  const config = s3Config();
  const client = new AwsClient({
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    service: "s3",
    region: config.region,
  });
  const url = new URL(
    `${config.endpoint.replace(/\/+$/, "")}/${config.bucket}`,
  );
  url.searchParams.set("uploads", "");
  url.searchParams.set("prefix", prefix);
  const response = await client.fetch(url.toString());
  const text = await response.text();
  assert.equal(response.status, 200, text);
  return xmlValues(text, "Key");
}
