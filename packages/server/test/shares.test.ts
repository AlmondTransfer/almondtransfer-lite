// Shares (DECISIONS D71; FORMAT.md section 1b): one link that opens files and changes nothing, on
// node:sqlite and on D1. The API is called directly, as a client that skips the app's pages would.
//
// Seen failing on 2026-12-21, each break applied to api.ts and then undone:
// - "opens its files and cannot add": with a share's changes taking the link's token as well; with the
//   manage token not checked; with files added, or the share finished, without a token; with a share
//   closed like a request; and with the token's hash shown to whoever asks.
// - "takes no manage token": with files added to a request that names one.
// - "time starts when it is finished": with the time counted from the start; with the files keeping
//   their own; and with a second finish moving the end.
// - "never finished": with its files kept for the time chosen; and with a share finished without files.
// - "only the plan's choices": with any time, or any number of downloads, taken; and with 5 GiB or 50
//   files allowed.
// - "the bucket's own rule", on 2026-12-25: with the 5-day choice given to requests too; with a share kept
//   7 days; and with the rule in infra/main.tf at 6 days.
// - "with no limit": with every file free of a limit; and with none.
// - "only so many shares a day": with shares counted as requests.
// - "turned off": with the switch ignored.
// - "one bot check": with a share not checked; and with each of its files checked.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  ownerTokenHash,
  requesterKeys,
  senderKeys,
  toBase64url,
} from "@almondtransfer-lite/crypto";
import { defaultPlan, planWith } from "../src/plan.ts";
import { rows, sql } from "../src/sql.ts";
import { objectKey } from "../src/remove.ts";
import { FILE_DAYS, UPLOAD_DAYS } from "../src/setup.ts";
import { sweep } from "../src/sweep.ts";
import {
  createRequest,
  createShare,
  delivery,
  newRequester,
  newServer,
  newSharer,
  randomBytes,
  sendFile,
  type Server,
  type Sharer,
} from "./helpers.ts";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const GiB = 1024 ** 3;

const addFile = (server: Server, id: string, sharer: Sharer, bytes = 1000) =>
  sendFile(
    server,
    id,
    sharer,
    randomBytes(bytes),
    "file.bin",
    delivery(),
    sharer.manageToken64,
  );
const finish = (server: Server, id: string, sharer: Sharer) =>
  server.call("POST", `/api/requests/${id}/finish`, {
    manageToken: sharer.manageToken64,
  });
const list = (server: Server, id: string, sharer: Sharer) =>
  server.call("POST", `/api/requests/${id}/list`, {
    ownerToken: sharer.ownerToken64,
  });
const download = (server: Server, fileId: string, sharer: Sharer) =>
  server.call("POST", `/api/files/${fileId}/download`, {
    ownerToken: sharer.ownerToken64,
  });

test("a share's link opens its files and cannot add, finish, remove or delete; the manage token can, and opens nothing (C13)", async () => {
  const server = newServer();
  const sharer = await newSharer();
  const id = await createShare(server, sharer);
  const { fileId } = await addFile(server, id, sharer);

  // Everything the link's secret gives: whoever has it can work all of this out.
  const keys = requesterKeys(sharer.secret);
  const { noteKey, uploadKey } = senderKeys(keys.linkKey);
  const fromLink = {
    secret: toBase64url(sharer.secret),
    ownerToken: toBase64url(keys.ownerToken),
    ownerTokenHash: toBase64url(ownerTokenHash(keys.ownerToken)),
    linkKey: toBase64url(keys.linkKey),
    noteKey: toBase64url(noteKey),
    uploadKey: toBase64url(uploadKey),
  };
  assert.equal(fromLink.ownerToken, sharer.ownerToken64);
  const shown = await server.call("GET", `/api/requests/${id}`);
  assert.equal(shown.body.share, true);
  const hash = sharer.shareBody().manageTokenHash;
  assert.ok(!JSON.stringify(shown.body).includes(hash));

  const changes: [string, Record<string, unknown>][] = [
    [`/api/requests/${id}/files`, { size: 1, deliveryId: delivery() }],
    [`/api/requests/${id}/finish`, {}],
    [`/api/requests/${id}/remove`, { fileIds: [fileId] }],
    [`/api/requests/${id}/delete`, {}],
  ];
  for (const [path, rest] of changes) {
    for (const [name, value] of Object.entries({ ...fromLink, hash })) {
      const guessed = await server.call("POST", path, {
        ...rest,
        manageToken: value,
      });
      assert.equal(guessed.status, 403, `${path} with ${name}`);
    }
    // The link's own token, in its own place: refused as well, not read as an owner's.
    const asOwner = await server.call("POST", path, {
      ...rest,
      ownerToken: sharer.ownerToken64,
    });
    assert.ok([400, 403].includes(asOwner.status), `${path} as an owner`);
    const both = await server.call("POST", path, {
      ...rest,
      ownerToken: sharer.ownerToken64,
      manageToken: sharer.manageToken64,
    });
    assert.ok([400, 403].includes(both.status), `${path} with both`);
    const neither = await server.call("POST", path, rest);
    assert.ok([400, 403].includes(neither.status), `${path} with neither`);
  }
  // A share is finished, never closed, whoever asks.
  for (const token of [
    { ownerToken: sharer.ownerToken64 },
    { manageToken: sharer.manageToken64 },
  ])
    assert.equal(
      (await server.call("POST", `/api/requests/${id}/close`, token)).status,
      400,
    );

  // The other way round: the manage token opens nothing.
  for (const path of [
    `/api/requests/${id}/list`,
    `/api/files/${fileId}/download`,
  ]) {
    const opened = await server.call("POST", path, {
      ownerToken: sharer.manageToken64,
    });
    assert.equal(opened.status, 403, path);
  }

  // Nothing changed, and each token does what it is for (positive controls).
  const listed = await list(server, id, sharer);
  assert.equal(listed.status, 200);
  assert.equal(listed.body.share, true);
  assert.equal(listed.body.closed, false);
  assert.deepEqual(
    listed.body.files?.map((file) => file.fileId),
    [fileId],
  );
  assert.equal((await download(server, fileId, sharer)).status, 200);
  const more = await addFile(server, id, sharer);
  assert.equal((await finish(server, id, sharer)).status, 200);
  const manage = { manageToken: sharer.manageToken64 };
  const removed = await server.call("POST", `/api/requests/${id}/remove`, {
    ...manage,
    fileIds: [more.fileId],
  });
  assert.equal(removed.status, 200);
  assert.equal((await list(server, id, sharer)).body.files?.length, 1);
  const gone = await server.call("POST", `/api/requests/${id}/delete`, manage);
  assert.equal(gone.status, 200);
  assert.equal((await list(server, id, sharer)).status, 404);
  assert.deepEqual(await server.storage.list(`files/${id}/`), []);
  assert.deepEqual(server.errors, []);
});

test("a request that asks for files takes no manage token, and is not finished", async () => {
  const server = newServer();
  const requester = await newRequester();
  const sharer = await newSharer();
  const id = await createRequest(server, requester);
  const { fileId } = await sendFile(server, id, requester, randomBytes(10));
  const manage = { manageToken: sharer.manageToken64 };
  for (const [path, rest] of [
    [`/api/requests/${id}/files`, { size: 1, deliveryId: delivery() }],
    [`/api/requests/${id}/finish`, {}],
    [`/api/requests/${id}/remove`, { fileIds: [fileId] }],
    [`/api/requests/${id}/delete`, {}],
  ] as const)
    assert.equal(
      (await server.call("POST", path, { ...rest, ...manage })).status,
      400,
      path,
    );
  const listed = await server.call("POST", `/api/requests/${id}/list`, {
    ownerToken: requester.ownerToken64,
  });
  assert.equal(listed.body.share, false);
  assert.equal(listed.body.files?.length, 1);
});

test("a share's time starts when it is finished, and the link and every file end together", async () => {
  const server = newServer();
  const sharer = await newSharer();
  const id = await createShare(server, sharer, { expiresIn: 60 * 60 });
  await addFile(server, id, sharer);
  server.advance(3 * HOUR); // a slow upload: longer than the hour chosen
  await addFile(server, id, sharer);
  const finished = await finish(server, id, sharer);
  assert.equal(finished.status, 200, JSON.stringify(finished.body));
  const end = server.deps.now() + HOUR;
  assert.equal(finished.body.expiresAt, end);
  const listed = await list(server, id, sharer);
  assert.equal(listed.body.closed, true);
  assert.equal(listed.body.expiresAt, end);
  assert.deepEqual(
    listed.body.files?.map((file) => file.expiresAt),
    [end, end],
  );

  // Asked again it says the same, and moves nothing.
  server.advance(HOUR / 2);
  assert.equal((await finish(server, id, sharer)).body.expiresAt, end);
  const late = await server.call("POST", `/api/requests/${id}/files`, {
    size: 1,
    deliveryId: delivery(),
    manageToken: sharer.manageToken64,
  });
  assert.deepEqual([late.status, late.body.error], [409, "closed"]);

  // The name and message can be read for as long as the files.
  server.advance(HOUR / 2 - 1000);
  await sweep(server.deps, 50);
  const last = await server.call("GET", `/api/requests/${id}`);
  assert.ok((last.body.sealedNote ?? "").length > 0);
  assert.equal((await list(server, id, sharer)).body.files?.length, 2);
  assert.equal((await server.storage.list(`files/${id}/`)).length, 2);
  server.advance(1000);
  assert.equal((await list(server, id, sharer)).status, 410);
  assert.equal((await server.call("GET", `/api/requests/${id}`)).status, 410);
  await sweep(server.deps, 50);
  assert.deepEqual(await server.storage.list(`files/${id}/`), []);
});

test("a share never finished is gone a day after it was started, whatever time was chosen", async () => {
  const server = newServer();
  const sharer = await newSharer();
  const id = await createShare(server, sharer, { expiresIn: 3 * 24 * 60 * 60 });
  assert.deepEqual(
    [(await finish(server, id, sharer)).body.error],
    ["nothing-shared"],
  );
  const { fileId } = await addFile(server, id, sharer);
  const key = objectKey(id, fileId);
  server.advance(DAY - 1000);
  await sweep(server.deps, 50);
  assert.notEqual(await server.storage.size(key), undefined);
  server.advance(1000);
  assert.equal((await finish(server, id, sharer)).status, 410);
  await sweep(server.deps, 50);
  assert.equal(await server.storage.size(key), undefined);
});

test("only the plan's choices are taken, and a share takes no more files or bytes than the plan allows (C5)", async () => {
  const server = newServer();
  const sharer = await newSharer();
  const create = (body: Record<string, unknown>) =>
    server.call("POST", "/api/shares", body);
  for (const [field, values] of Object.entries({
    expiresIn: [0, 599, 5 * 86400 + 1, 7 * 86400, "600", null],
    downloadsPerFile: [-1, 2, 3, 11, 1000, "0", null],
    maxBytes: [5 * GiB],
    maxFiles: [50],
    manageTokenHash: ["", toBase64url(new Uint8Array(31))],
    ownerToken: [sharer.ownerToken64],
  }))
    for (const value of values)
      assert.equal(
        (await create(sharer.shareBody({ [field]: value }))).status,
        400,
        `${field} = ${String(value)}`,
      );
  const { share } = defaultPlan;
  for (const expiresIn of share.expiresIn)
    assert.equal((await create(sharer.shareBody({ expiresIn }))).status, 201);
  for (const downloadsPerFile of share.downloadsPerFile)
    assert.equal(
      (await create(sharer.shareBody({ downloadsPerFile }))).status,
      201,
    );

  const start = (id: string, size: number) =>
    server.call("POST", `/api/requests/${id}/files`, {
      size,
      deliveryId: delivery(),
      manageToken: sharer.manageToken64,
    });
  const many = await createShare(server, sharer);
  for (let n = 0; n < 20; n++)
    assert.equal((await start(many, 1)).status, 201, String(n));
  assert.equal((await start(many, 1)).body.error, "too-many-files");
  const large = await createShare(server, sharer);
  assert.equal((await start(large, 3 * GiB + 1)).body.error, "too-large");
  assert.equal((await start(large, 3 * GiB)).status, 201);
  assert.equal((await start(large, 1)).body.error, "too-large");
});

test("the bucket's own rule never deletes a file whose link still works", () => {
  const { share, expiresIn } = defaultPlan;
  const longest = Math.max(...expiresIn);
  const oldest = {
    // Sent as the link stops taking files, then kept as long again.
    request: 2 * longest,
    share: share.uploadSeconds + Math.max(...share.expiresIn),
  };
  // The rule counts from the start of the upload, so an upload's own time comes on top.
  for (const [kind, seconds] of Object.entries(oldest))
    assert.ok(
      seconds + UPLOAD_DAYS * 86400 <= FILE_DAYS * 86400,
      `${kind}: ${String(seconds / 86400)} days`,
    );
  // The hosted service's bucket gets the same rule from Terraform.
  const terraform = readFileSync(
    new URL("../../../infra/main.tf", import.meta.url),
    "utf8",
  );
  const ages = [...terraform.matchAll(/max_age = (?:(\d+) \* )?86400 /g)];
  assert.deepEqual(
    ages.map(([, days]) => Number(days ?? "1")),
    [FILE_DAYS, UPLOAD_DAYS],
  );
});

test("with no limit, downloads are counted and never run out; with one, they do", async () => {
  const server = newServer();
  const sharer = await newSharer();
  const free = await createShare(server, sharer, { downloadsPerFile: 0 });
  const file = await addFile(server, free, sharer);
  await finish(server, free, sharer);
  for (let n = 0; n < 12; n++) {
    const issued = await download(server, file.fileId, sharer);
    assert.equal(issued.status, 200, String(n));
    assert.equal(issued.body.downloadsLeft, null);
  }
  const [entry] = (await list(server, free, sharer)).body.files ?? [];
  assert.deepEqual([entry?.downloads, entry?.downloadsLeft], [12, null]);
  server.advance(7 * HOUR); // past the time after which a file with none left goes
  await sweep(server.deps, 50);
  assert.equal((await download(server, file.fileId, sharer)).status, 200);

  const once = await createShare(server, sharer, { downloadsPerFile: 1 });
  const only = await addFile(server, once, sharer);
  await finish(server, once, sharer);
  const [before] = (await list(server, once, sharer)).body.files ?? [];
  assert.deepEqual([before?.downloads, before?.downloadsLeft], [0, 1]);
  assert.equal(
    (await download(server, only.fileId, sharer)).body.downloadsLeft,
    0,
  );
  const [after] = (await list(server, once, sharer)).body.files ?? [];
  assert.deepEqual([after?.downloads, after?.downloadsLeft], [1, 0]);
  assert.equal(
    (await download(server, only.fileId, sharer)).body.error,
    "no-downloads-left",
  );
});

test("a visitor makes only so many shares a day, counted apart from their requests; others may too", async () => {
  const server = newServer({
    ...defaultPlan,
    sharesPerVisitorPerDay: 2,
    requestsPerVisitorPerDay: 1,
  });
  const sharer = await newSharer();
  const requester = await newRequester();
  const share = () => server.call("POST", "/api/shares", sharer.shareBody());
  const ask = () =>
    server.call("POST", "/api/requests", requester.createBody());
  server.from("203.0.113.7");
  assert.equal((await ask()).status, 201);
  assert.equal((await share()).status, 201);
  assert.equal((await share()).status, 201);
  assert.equal((await share()).body.error, "too-many-today");
  assert.equal((await ask()).body.error, "too-many-today");
  server.from("203.0.113.8");
  assert.equal((await share()).status, 201);
  assert.equal((await ask()).status, 201);
  server.from("203.0.113.7");
  server.advance(DAY);
  assert.equal((await share()).status, 201);
  const [kept] = await rows(
    server.db,
    sql(`SELECT count(*) AS n FROM requests`),
  );
  assert.equal(Number(kept?.["n"]), 6);
});

test("with sharing turned off no share is made, and those made before go on", async () => {
  const sharer = await newSharer();
  const server = newServer();
  const id = await createShare(server, sharer);
  await addFile(server, id, sharer);
  await finish(server, id, sharer);
  const off = newServer(planWith('{"share":false}'), {}, { db: server.db });
  const refused = await off.call("POST", "/api/shares", sharer.shareBody());
  assert.deepEqual([refused.status, refused.body.error], [403, "sharing-off"]);
  assert.equal((await list(off, id, sharer)).body.files?.length, 1);
  const requester = await newRequester();
  await createRequest(off, requester); // asking goes on
});

test("one bot check makes a share and covers its files; none makes nothing", async () => {
  const used: string[] = [];
  const server = newServer(
    defaultPlan,
    {},
    {
      human: (token) => {
        used.push(token);
        return Promise.resolve(token === "good");
      },
    },
  );
  const sharer = await newSharer();
  const share = (check?: string) =>
    server.call("POST", "/api/shares", {
      ...sharer.shareBody(),
      ...(check !== undefined && { check }),
    });
  assert.equal((await share()).body.error, "human-check-failed");
  assert.equal((await share("bad")).body.error, "human-check-failed");
  const made = await share("good");
  assert.equal(made.status, 201);
  const id = made.body.requestId as string;
  await addFile(server, id, sharer);
  await addFile(server, id, sharer);
  assert.equal((await finish(server, id, sharer)).status, 200);
  assert.deepEqual(used, ["bad", "good"]);
});
