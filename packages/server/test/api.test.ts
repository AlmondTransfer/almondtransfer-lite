// The API end to end, with the real format code and a real bucket: what a requester and a sender do.
//
// Seen failing on 2026-12-18, "a report is kept": with the reason not checked; with the email not
// checked; with no cap on reports for one request; with any id accepted. On 2026-12-18 (D50): with no
// minimum for what happened; with it counted in UTF-16 units; and with it not trimmed first. On 2026-12-22
// (D73): with all reports of a request counted together.
// Seen failing on 2026-12-21, D68:
// - "only so many files": with the trigger that counts starts doing nothing, so with no cap, as before;
//   and with the cap only in the insert (the page said there was room).
// - "even if its answer was lost": with completion believing the bucket's second answer, as before.
// - "completed twice at once": with the object removed whenever the row was not this call's to change,
//   as before.
// - "given up": with only the unfinished upload cancelled, as before (the object stayed), and with the
//   object removed before the file is marked (its completion was accepted).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bodySize,
  decryptBody,
  fromBase64url,
  openCard,
  openNote,
  toBase64url,
} from "@almondtransfer-lite/crypto";
import { handle } from "../src/api.ts";
import { defaultPlan } from "../src/plan.ts";
import type { FileStarted } from "../src/replies.ts";
import { rows, sql } from "../src/sql.ts";
import {
  backend,
  createRequest,
  encryptFile,
  newRequester,
  newServer,
  delivery,
  putParts,
  randomBytes,
  sendFile,
  type Requester,
  type Server,
} from "./helpers.ts";

const MiB = 1024 * 1024;

// Positive control for the D1 run (scripts/test-unit.ts): the database is the one asked for. Wrangler's
// migrations record themselves in d1_migrations; node:sqlite's in user_version.
//
// Seen failing on 2026-12-18 in the D1 run: with helpers.ts ignoring SQL_BACKEND (no d1_migrations
// table), and with d1.ts passing an empty batch to D1 ("No SQL statements detected"). With d1.ts leaving
// BLOBs as arrays of numbers, 9 of the 19 API tests failed in the D1 run.
test(`the metadata is on ${backend}, with its migrations applied`, async () => {
  const { db } = newServer();
  const tables = await rows(
    db,
    sql(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`),
  );
  assert.deepEqual(await db.batch([]), []); // D1 itself refuses an empty batch
  const names = tables.map((row) => row["name"]);
  assert.ok(names.includes("requests") && names.includes("usage"));
  assert.equal(names.includes("d1_migrations"), backend === "d1");
  if (backend === "d1")
    assert.deepEqual(
      (await rows(db, sql(`SELECT name FROM d1_migrations`))).map(
        (row) => row["name"],
      ),
      [
        "0001_init.sql",
        "0002_clock_per_file.sql",
        "0003_reports.sql",
        "0004_sweep.sql",
        "0005_safeguards.sql",
        "0006_visitors.sql",
        "0007_uploads.sql",
        "0008_shares.sql",
        "0009_abuse.sql",
        "0010_notices.sql",
      ],
    );
  else
    assert.deepEqual(
      (await rows(db, sql(`PRAGMA user_version`))).map(
        (row) => row["user_version"],
      ),
      [10],
    );
});

test("a file goes from a sender to the requester and opens", async () => {
  const server = newServer();
  const requester = await newRequester();
  const id = await createRequest(server, requester);

  // The sender's page reads the request and checks the recipient through the note (C4).
  const request = await server.call("GET", `/api/requests/${id}`);
  assert.equal(request.status, 200);
  assert.equal(request.body.format, 1);
  assert.equal(request.body.recipient, requester.recipient);
  assert.equal(request.body.open, true);
  assert.equal(request.body.filesLeft, 50);
  assert.deepEqual(
    openNote(
      fromBase64url(request.body.sealedNote as string),
      requester.sender.noteKey,
      request.body.recipient,
    ),
    { name: "Q4 receipts", message: "Please send your files." },
  );

  // Two parts: 16 MiB and the rest.
  const plaintext = randomBytes(16 * MiB + 1000);
  const { fileId } = await sendFile(
    server,
    id,
    requester,
    plaintext,
    "tax.pdf",
  );
  assert.deepEqual(await server.storage.list(`files/${id}/`), [
    `files/${id}/${fileId}`,
  ]);

  const listed = await server.call("POST", `/api/requests/${id}/list`, {
    ownerToken: requester.ownerToken64,
  });
  assert.equal(listed.status, 200);
  assert.equal(listed.body.files?.length, 1);
  const entry = listed.body.files[0];
  assert.ok(entry);
  assert.equal(entry.fileId, fileId);
  const card = await openCard(
    fromBase64url(entry.card),
    requester.identity,
    requester.sender.uploadKey,
  );
  assert.equal(card.name, "tax.pdf");
  assert.equal(card.size, plaintext.length);

  const download = await server.call("POST", `/api/files/${fileId}/download`, {
    ownerToken: requester.ownerToken64,
  });
  assert.equal(download.status, 200);
  assert.equal(download.body.downloadsLeft, 4);
  const response = await fetch(download.body.url as string);
  assert.equal(response.status, 200);
  assert.ok(response.body);
  const opened = await decryptBody(response.body, requester.identity, card);
  assert.deepEqual(
    new Uint8Array(await new Response(opened).arrayBuffer()),
    plaintext,
  );
  assert.deepEqual(server.errors, []);
});

// Seen failing on 2026-12-17 with the objects not removed on delete.
test("delete removes the objects, the request and its files", async () => {
  const server = newServer();
  const requester = await newRequester();
  const id = await createRequest(server, requester);
  await sendFile(server, id, requester, randomBytes(100));
  await sendFile(server, id, requester, randomBytes(70000));
  const started = await server.call("POST", `/api/requests/${id}/files`, {
    size: 10,
    deliveryId: delivery(),
  });
  assert.equal(started.status, 201); // an upload still in progress
  assert.equal((await server.storage.list(`files/${id}/`)).length, 2);

  const owner = { ownerToken: requester.ownerToken64 };
  const deleted = await server.call(
    "POST",
    `/api/requests/${id}/delete`,
    owner,
  );
  assert.equal(deleted.status, 200);
  assert.deepEqual(await server.storage.list(`files/${id}/`), []);
  assert.equal((await server.call("GET", `/api/requests/${id}`)).status, 404);
  assert.equal(
    (await server.call("POST", `/api/requests/${id}/list`, owner)).status,
    404,
  );
  // Repeating it retries the bucket and still succeeds.
  assert.equal(
    (await server.call("POST", `/api/requests/${id}/delete`, owner)).status,
    200,
  );
  assert.deepEqual(server.errors, []);
});

// Seen failing on 2026-12-17 with abort leaving the file counted: the third start got 409.
test("aborting a file frees its place", async () => {
  const server = newServer();
  const requester = await newRequester();
  const id = await createRequest(server, requester, { maxFiles: 1 });
  const first = await server.call("POST", `/api/requests/${id}/files`, {
    size: 10,
    deliveryId: delivery(),
  });
  assert.equal(first.status, 201);
  const second = await server.call("POST", `/api/requests/${id}/files`, {
    size: 10,
    deliveryId: delivery(),
  });
  assert.equal(second.status, 409);
  assert.equal(second.body.error, "too-many-files");
  const aborted = await server.call(
    "POST",
    `/api/files/${first.body.fileId as string}/abort`,
    {
      uploadToken: first.body.uploadToken,
    },
  );
  assert.equal(aborted.status, 200);
  const third = await server.call("POST", `/api/requests/${id}/files`, {
    size: 10,
    deliveryId: delivery(),
  });
  assert.equal(third.status, 201);
});

// Seen failing on 2026-12-17 with the method check removed: GET /api/requests reached createRequest.
// A non-canonical id and an unknown one both answer 404, so that case cannot tell the two checks apart.
test("a request starts only so many files, given up or not, and then takes no more (D68)", async () => {
  const server = newServer({ ...defaultPlan, spareStarts: 2 });
  const requester = await newRequester();
  const id = await createRequest(server, requester, { maxFiles: 1 });
  const start = () =>
    server.call("POST", `/api/requests/${id}/files`, {
      size: 10,
      deliveryId: delivery(),
    });
  const left = async () =>
    (await server.call("GET", `/api/requests/${id}`)).body.filesLeft;
  for (let i = 0; i < 3; i++) {
    assert.equal(await left(), 1);
    const started = await start();
    assert.equal(started.status, 201, `start ${String(i)}`);
    const { fileId, uploadToken } = started.body;
    const given = await server.call(
      "POST",
      `/api/files/${fileId as string}/abort`,
      { uploadToken },
    );
    assert.equal(given.status, 200);
  }
  assert.equal(await left(), 0);
  const refused = await start();
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error, "too-many-files");
  assert.deepEqual(server.errors, []);
});

/** A file with every part in the bucket, ready to be completed. */
async function uploaded(
  server: Server,
  id: string,
  requester: Requester,
  bytes: Uint8Array,
) {
  const { body, card } = await encryptFile(requester, bytes);
  const started = await server.call("POST", `/api/requests/${id}/files`, {
    size: bytes.length,
    deliveryId: delivery(),
  });
  const { fileId, uploadToken, partSize } = started.body as FileStarted;
  const parts = await server.call("POST", `/api/files/${fileId}/parts`, {
    uploadToken,
    first: 1,
    count: 1,
  });
  const etags = await putParts(parts.body.urls ?? [], body, partSize);
  const [row] = await rows(
    server.db,
    sql(`SELECT upload_id FROM files WHERE id = ?`, fileId),
  );
  return {
    fileId,
    key: `files/${id}/${fileId}`,
    uploadId: String(row?.["upload_id"]),
    etags,
    body,
    complete: { uploadToken, etags, card: toBase64url(card) },
    abort: { uploadToken },
  };
}

/** The server's API with some of its storage's answers changed. */
const callWith = (
  server: Server,
  change: (storage: Server["storage"]) => Partial<Server["storage"]>,
  path: string,
  body: unknown,
) =>
  handle(
    new Request(`https://almondtransfer.test${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    {
      ...server.deps,
      storage: { ...server.storage, ...change(server.storage) },
    },
  );

const objects = (server: Server, id: string) =>
  server.storage.list(`files/${id}/`);

test("a file the bucket has is taken, even if its answer was lost and asking again was refused", async () => {
  const server = newServer();
  const requester = await newRequester();
  const id = await createRequest(server, requester);
  const file = await uploaded(server, id, requester, randomBytes(500));
  // The first time worked, and its answer never came. The bucket now knows no such upload.
  assert.ok(
    await server.storage.finishUpload(file.key, file.uploadId, file.etags),
  );
  assert.equal(
    await server.storage.finishUpload(file.key, file.uploadId, file.etags),
    false,
  );
  const path = `/api/files/${file.fileId}/complete`;
  const completed = await server.call("POST", path, file.complete);
  assert.equal(completed.status, 200, JSON.stringify(completed.body));
  const download = await server.call(
    "POST",
    `/api/files/${file.fileId}/download`,
    { ownerToken: requester.ownerToken64 },
  );
  const got = await fetch(download.body.url as string);
  assert.deepEqual(new Uint8Array(await got.arrayBuffer()), file.body);

  // One whose parts are not all there is still refused.
  const missing = await uploaded(server, id, requester, randomBytes(500));
  const refused = await server.call(
    "POST",
    `/api/files/${missing.fileId}/complete`,
    { ...missing.complete, etags: ['"00000000000000000000000000000000"'] },
  );
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error, "upload-incomplete");
  assert.deepEqual(server.errors, []);
});

test("a file completed twice at once keeps its object", async () => {
  const server = newServer();
  const requester = await newRequester();
  const id = await createRequest(server, requester);
  const file = await uploaded(server, id, requester, randomBytes(500));
  const path = `/api/files/${file.fileId}/complete`;
  let inner = 0;
  const outer = await callWith(
    server,
    (storage) => ({
      // The second call runs whole while the first waits for the bucket.
      finishUpload: async (...args) => {
        const finished = await storage.finishUpload(...args);
        inner = (await server.call("POST", path, file.complete)).status;
        return finished;
      },
    }),
    path,
    file.complete,
  );
  assert.deepEqual([inner, outer.status], [200, 200]);
  assert.deepEqual(await objects(server, id), [file.key]);
  const listed = await server.call("POST", `/api/requests/${id}/list`, {
    ownerToken: requester.ownerToken64,
  });
  assert.equal(listed.body.files?.length, 1);
  assert.deepEqual(server.errors, []);
});

test("a file given up leaves nothing in the bucket, and one completed at the same moment keeps its object", async () => {
  const server = newServer();
  const requester = await newRequester();
  const id = await createRequest(server, requester);
  // Finished in the bucket, though the sender was never told.
  const file = await uploaded(server, id, requester, randomBytes(500));
  assert.ok(
    await server.storage.finishUpload(file.key, file.uploadId, file.etags),
  );
  assert.deepEqual(await objects(server, id), [file.key]);
  const path = `/api/files/${file.fileId}/abort`;
  assert.equal((await server.call("POST", path, file.abort)).status, 200);
  assert.deepEqual(await objects(server, id), []);

  // Completed between the giving up's two steps: whichever is marked first wins, and the two agree.
  const other = await uploaded(server, id, requester, randomBytes(500));
  let completed = 0;
  const given = await callWith(
    server,
    (storage) => ({
      abortUpload: async (...args) => {
        const complete = `/api/files/${other.fileId}/complete`;
        completed = (await server.call("POST", complete, other.complete))
          .status;
        return storage.abortUpload(...args);
      },
    }),
    `/api/files/${other.fileId}/abort`,
    other.abort,
  );
  assert.equal(given.status, 200);
  assert.equal(completed, 409);
  assert.deepEqual(await objects(server, id), []);
  const [row] = await rows(
    server.db,
    sql(`SELECT state FROM files WHERE id = ?`, other.fileId),
  );
  assert.equal(row?.["state"], "aborted");
  assert.deepEqual(server.errors, []);
});

test("unknown paths, methods and ids", async () => {
  const server = newServer();
  const requester = await newRequester();
  const id = await createRequest(server, requester);
  assert.equal((await server.call("GET", "/api/nothing")).status, 404);
  assert.equal((await server.call("GET", "/api/requests")).status, 405);
  assert.equal(
    (await server.call("DELETE", `/api/requests/${id}`)).status,
    405,
  );
  // 22 characters, but not the canonical text of 16 bytes.
  const noncanonical = `${id.slice(0, 21)}B`;
  assert.equal(
    (await server.call("GET", `/api/requests/${noncanonical}`)).status,
    404,
  );
  assert.equal(
    (await server.call("GET", `/api/requests/${"A".repeat(22)}`)).status,
    404,
  );
  assert.equal((await server.call("GET", `/api/requests/${id}`)).status, 200); // positive control
});

const minutes = 60 * 1000;

// Seen failing on 2026-12-18 with each file kept only until the link stopped.
test("each file is kept for the chosen time after it arrives, even after the link stops", async () => {
  const server = newServer();
  const requester = await newRequester();
  const id = await createRequest(server, requester, { expiresIn: 10 * 60 });
  const owner = { ownerToken: requester.ownerToken64 };
  const list = () => server.call("POST", `/api/requests/${id}/list`, owner);
  const download = (fileId: string) =>
    server.call("POST", `/api/files/${fileId}/download`, owner);

  const first = await sendFile(server, id, requester, randomBytes(100));
  server.advance(6 * minutes);
  const second = await sendFile(server, id, requester, randomBytes(100));
  const listed = await list();
  assert.equal(listed.status, 200);
  const [a, b] = listed.body.files ?? [];
  assert.ok(a && b);
  assert.deepEqual(
    [a.fileId, a.expiresAt - a.arrivedAt, b.fileId, b.expiresAt - b.arrivedAt],
    [first.fileId, 10 * minutes, second.fileId, 10 * minutes],
  );

  // 11 minutes: the link takes no more files and the first file is gone; the second is kept.
  server.advance(5 * minutes);
  const late = await server.call("POST", `/api/requests/${id}/files`, {
    size: 1,
    deliveryId: delivery(),
  });
  assert.equal(late.status, 410);
  const kept = await list();
  assert.equal(kept.status, 200);
  assert.deepEqual(
    kept.body.files?.map((file) => file.fileId),
    [second.fileId],
  );
  assert.equal((await download(first.fileId)).status, 410);
  assert.equal((await download(second.fileId)).status, 200);

  // 17 minutes: past the second file's time too.
  server.advance(6 * minutes);
  assert.equal((await list()).status, 410);
  assert.equal((await download(second.fileId)).status, 410);
  assert.deepEqual(server.errors, []);
});

// Seen failing on 2026-12-18 with remove's request check made always true (another request's file
// went), and with the bucket left alone (the objects stayed).
test("remove deletes only the files named, from the bucket too, and counts them once", async () => {
  const server = newServer();
  const requester = await newRequester();
  const id = await createRequest(server, requester);
  const other = await createRequest(server, requester); // same owner token, another request
  const together = delivery();
  const kept = await sendFile(
    server,
    id,
    requester,
    randomBytes(100),
    "a",
    together,
  );
  const goneA = await sendFile(
    server,
    id,
    requester,
    randomBytes(200),
    "b",
    together,
  );
  const alone = delivery();
  const goneB = await sendFile(
    server,
    id,
    requester,
    randomBytes(300),
    "c",
    alone,
  );
  const elsewhere = await sendFile(server, other, requester, randomBytes(400));
  const owner = { ownerToken: requester.ownerToken64 };
  const list = async (requestId: string) =>
    new Map(
      (
        (await server.call("POST", `/api/requests/${requestId}/list`, owner))
          .body.files ?? []
      ).map((file) => [file.fileId, file.deliveryId]),
    );
  const remove = (fileIds: unknown) =>
    server.call("POST", `/api/requests/${id}/remove`, { ...owner, fileIds });
  const deleted = async () =>
    (
      await rows(
        server.db,
        sql(
          `SELECT bytes FROM usage WHERE type = 'bytes_deleted' AND request_id = ?`,
          id,
        ),
      )
    ).map((row) => row["bytes"]);

  // Files sent together share their sending's id (positive control for what follows).
  assert.deepEqual(
    await list(id),
    new Map([
      [kept.fileId, together],
      [goneA.fileId, together],
      [goneB.fileId, alone],
    ]),
  );

  const removed = await remove([goneA.fileId, goneB.fileId, elsewhere.fileId]);
  assert.equal(removed.status, 200);
  assert.deepEqual(await list(id), new Map([[kept.fileId, together]]));
  assert.deepEqual(await server.storage.list(`files/${id}/`), [
    `files/${id}/${kept.fileId}`,
  ]);
  assert.equal((await list(other)).size, 1);
  assert.deepEqual(await server.storage.list(`files/${other}/`), [
    `files/${other}/${elsewhere.fileId}`,
  ]);
  assert.deepEqual(await deleted(), [bodySize(200) + bodySize(300)]);

  // Again: allowed, and nothing more is counted.
  assert.equal((await remove([goneA.fileId])).status, 200);
  assert.deepEqual(await deleted(), [bodySize(200) + bodySize(300)]);

  for (const fileIds of [
    [],
    [kept.fileId, kept.fileId],
    ["not-an-id"],
    kept.fileId,
    Array.from({ length: 251 }, delivery),
  ])
    assert.equal((await remove(fileIds)).status, 400);
  assert.equal((await list(id)).size, 1);
  assert.deepEqual(server.errors, []);
});

test("a report is kept, each field checked and capped, for a request that exists, at most 50 times", async () => {
  const server = newServer();
  const requester = await newRequester();
  const id = await createRequest(server, requester);
  const good = {
    reason: "phishing",
    details: "d".repeat(4000),
    email: "someone@example.com",
    name: "Your bank",
    message: "Send us your card number.",
  };
  const report = (body: unknown, requestId = id) =>
    server.call("POST", `/api/requests/${requestId}/report`, body);
  assert.equal((await report(good)).status, 200);
  // What happened is said in at least 15 characters, counted after trimming, one per code point (D50).
  for (const details of ["a".repeat(15), "é".repeat(15), "😀".repeat(15)])
    assert.equal(
      (await report({ ...good, email: "", details })).status,
      200,
      details,
    );
  // A deleted request can still be reported; an id that never was a request cannot.
  const gone = await createRequest(server, requester);
  const owner = { ownerToken: requester.ownerToken64 };
  assert.equal(
    (await server.call("POST", `/api/requests/${gone}/delete`, owner)).status,
    200,
  );
  assert.equal((await report(good, gone)).status, 200);
  const unknown = await report(good, "AAAAAAAAAAAAAAAAAAAAAA");
  assert.deepEqual([unknown.status, unknown.body.error], [404, "not-found"]);
  const kept = await rows(
    server.db,
    sql(
      `SELECT reason, email, name, message FROM reports WHERE request_id = ?`,
      id,
    ),
  );
  assert.equal(kept.length, 4); // the good one, and the three of 15 characters
  assert.deepEqual(
    { ...kept[0] },
    {
      reason: "phishing",
      email: "someone@example.com",
      name: "Your bank",
      message: good.message,
    },
  );

  const noReason = Object.fromEntries(
    Object.entries(good).filter(([key]) => key !== "reason"),
  );
  for (const [what, body] of [
    ["an unknown reason", { ...good, reason: "spam" }],
    ["details too long", { ...good, details: "é".repeat(2001) }],
    ["no details", { ...good, details: "" }],
    ["details too short", { ...good, details: "a".repeat(14) }],
    [
      "details short once trimmed",
      { ...good, details: `  ${"a".repeat(14)}\n ` },
    ],
    ["14 characters, 28 UTF-16 units", { ...good, details: "😀".repeat(14) }],
    ["a name too long", { ...good, name: "n".repeat(401) }],
    ["a message too long", { ...good, message: "m".repeat(4001) }],
    ["not an email", { ...good, email: "someone" }],
    [
      "an email too long",
      { ...good, email: `${"a".repeat(64)}@${"b".repeat(190)}` },
    ],
    ["a number for text", { ...good, details: 5 }],
    ["a missing field", noReason],
    ["an extra field", { ...good, linkKey: "x" }],
  ] as const)
    assert.equal((await report(body)).status, 400, what);
  assert.equal((await report(good, "short")).status, 404);

  for (let n = 4; n < 50; n++) assert.equal((await report(good)).status, 200);
  const over = await report(good);
  assert.deepEqual([over.status, over.body.error], [429, "too-many-reports"]);
  // Counted apart, so 50 reports of something else cannot keep this one out (D73).
  const urgent = { ...good, reason: "child-abuse" };
  assert.equal((await report(urgent)).status, 200);
});
