// Abuse reports and locked links (D73), on node:sqlite and on D1: a report does nothing to its link unless
// the plan says so; a locked link's files are kept, encrypted, for the police, past their own time and until
// its lock ends.
//
// Seen failing on 2026-12-22, each break applied to the server's code and then undone:
// - "does nothing to its link": with the takedown on in the default plan; and with the lock on.
// - "comes down after the plan's time": with a report scheduling nothing; with a second one putting it off; and
//   with the sweep leaving the files.
// - "the operator keeps": with the next report taking it down; and with the first still due.
// - "ends every use at once": with the report handled as any other; with uses not ended; with the files on
//   their own time, or still going after their last download; with a due takedown still run; with the note
//   cleared; with a takedown deleting the files; and with them not moved.
// - "already under way": with the files' delete not asking whether the request is still there.
// - "once the police are told": with released files left under held/; with the notice not moving the files'
//   time; and with the 21st day cut short.
// - "keeps its rows and reports": with either purged; and with a lock that never ends.
// - "only once its copy is whole": with its size not checked; and with a late copy left behind.
// - "reminded once a day": at every run; on the first day; and of locks with a notice.
// - "a saved copy holds": with files looked for under files/ only. With the directory allowed to exist it
//   still passes: each file is refused on its own.
// - "only days that make sense": with any day taken; and with a second action ignored.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decryptBody, openCard, openNote } from "@almondtransfer-lite/crypto";
import { exportRequest } from "../src/export.ts";
import { moveHeld } from "../src/held.ts";
import { defaultPlan, planWith } from "../src/plan.ts";
import type { Reason } from "../src/reasons.ts";
import { rows, sql, type Row, type Statement } from "../src/sql.ts";
import { StorageError } from "../src/storage.ts";
import { sweep } from "../src/sweep.ts";
import {
  lockStatements,
  takeAction,
  takedownArgs,
  takedownStatements,
  type Action,
} from "../src/takedown.ts";
import {
  createRequest,
  createShare,
  delivery,
  newRequester,
  newServer,
  newSharer,
  randomBytes,
  sendFile,
  type Requester,
  type Server,
  uploadsUnder,
} from "./helpers.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const HELD_MS = defaultPlan.holdDays * DAY;
/** A plan whose reports act on their links; its time is a test's. */
const ACTING = planWith('{"takedownAfterSeconds":5400,"holdReported":true}');
const acting = () => newServer(ACTING);

async function report(server: Server, id: string, reason: Reason) {
  const reply = await server.call("POST", `/api/requests/${id}/report`, {
    reason,
    details: "Something is wrong with this link.",
    email: "",
    name: "",
    message: "",
  });
  assert.deepEqual([reply.status, reply.body], [200, { ok: true }]);
}

const act = (server: Server, id: string, action: Action, value = "") =>
  takeAction(
    server.db,
    id,
    { action, value },
    server.deps.now(),
    server.deps.plan,
  );

async function request(server: Server, id: string): Promise<Row | undefined> {
  return (
    await rows(server.db, sql(`SELECT * FROM requests WHERE id = ?`, id))
  )[0];
}
const works = async (server: Server, id: string) =>
  (await server.call("GET", `/api/requests/${id}`)).status === 200;
const inBucket = async (server: Server, id: string) => [
  (await server.storage.list(`files/${id}/`)).length,
  (await server.storage.list(`held/${id}/`)).length,
];
const day = (at: number) => new Date(at).toISOString().slice(0, 10);

/** A request with one file of `size` bytes in it. */
async function filled(
  server: Server,
  requester: Requester,
  size = 300,
  choices: Record<string, unknown> = {},
) {
  const id = await createRequest(server, requester, choices);
  return { id, ...(await sendFile(server, id, requester, randomBytes(size))) };
}

test("a report does nothing to its link, unless the plan says so", async () => {
  const server = newServer();
  const requester = await newRequester();
  for (const reason of ["phishing", "child-abuse"] as const) {
    const { id } = await filled(server, requester);
    await report(server, id, reason);
    server.advance(6 * HOUR);
    await sweep(server.deps, 50);
    assert.equal(await works(server, id), true, reason);
    assert.deepEqual(await inBucket(server, id), [1, 0], reason);
    assert.match(
      await act(server, id, "--status"),
      /: not deleted; .*; reports: 1$/,
    );
  }
  assert.deepEqual(server.errors, []);
});

test("a reported link comes down after the plan's time, not before, and its files are deleted", async () => {
  const server = acting();
  const requester = await newRequester();
  const { id, body } = await filled(server, requester);
  const other = await filled(server, requester);
  await report(server, id, "harassment");
  server.advance(45 * MINUTE);
  await report(server, id, "violence"); // a second report does not put it off
  const started = await server.call("POST", `/api/requests/${id}/files`, {
    size: 10,
    deliveryId: delivery(),
  });
  assert.equal(started.status, 201);

  server.advance(45 * MINUTE - 1);
  await sweep(server.deps, 50);
  assert.equal(await works(server, id), true);
  assert.deepEqual(await inBucket(server, id), [1, 0]);

  server.advance(1);
  assert.deepEqual(await sweep(server.deps, 50), { removed: 2, failed: 0 });
  assert.equal(await works(server, id), false);
  assert.deepEqual(await inBucket(server, id), [0, 0]);
  assert.deepEqual(await uploadsUnder(`files/${id}/`), []);
  const row = await request(server, id);
  assert.deepEqual(
    [Number(row?.["deleted_at"]), row?.["sealed_note"], row?.["takedown_at"]],
    [server.deps.now(), null, null],
  );
  const counted = await rows(
    server.db,
    sql(
      `SELECT bytes FROM usage WHERE type = 'bytes_deleted' AND request_id = ?`,
      id,
    ),
  );
  assert.deepEqual(
    counted.map((record) => Number(record["bytes"])),
    [body.length],
  );
  // The one nobody reported goes on.
  assert.equal(await works(server, other.id), true);
  assert.deepEqual(await inBucket(server, other.id), [1, 0]);
  assert.deepEqual(server.errors, []);
});

test("a link the operator keeps stays up, whatever is reported after, except child sexual abuse", async () => {
  const server = acting();
  const requester = await newRequester();
  const { id } = await filled(server, requester);
  await report(server, id, "copyright");
  assert.match(await act(server, id, "--status"), /not deleted, comes down /);
  assert.match(await act(server, id, "--keep"), /: not deleted, kept /);
  await report(server, id, "phishing");
  server.advance(3 * HOUR);
  await sweep(server.deps, 50);
  assert.equal(await works(server, id), true);
  assert.deepEqual(await inBucket(server, id), [1, 0]);

  await report(server, id, "child-abuse");
  assert.equal(await works(server, id), false);
  await assert.rejects(act(server, id, "--keep"), /already gone/);
  assert.deepEqual(server.errors, []);
});

test("a report of child sexual abuse ends every use at once, and keeps the files past their time", async () => {
  const server = acting();
  const requester = await newRequester();
  const owner = { ownerToken: requester.ownerToken64 };
  const { id, fileId, body } = await filled(server, requester, 70_000, {
    expiresIn: 600,
    downloadsPerFile: 1,
  });
  const drained = await sendFile(server, id, requester, randomBytes(400));
  const used = await server.call(
    "POST",
    `/api/files/${drained.fileId}/download`,
    owner,
  );
  assert.equal(used.status, 200); // no downloads left: it would go in 6 hours
  await report(server, id, "copyright"); // due later, which the lock overrides
  assert.equal(await works(server, id), true); // positive control

  await report(server, id, "child-abuse");
  // The answers are those of any deleted request, to its owner too.
  const deleted = await createRequest(server, requester);
  await server.call("POST", `/api/requests/${deleted}/delete`, owner);
  for (const [method, path, sent] of [
    ["GET", "", undefined],
    ["POST", "/list", owner],
    ["POST", "/close", owner],
    ["POST", "/remove", { ...owner, fileIds: [fileId] }],
    ["POST", "/files", { size: 10, deliveryId: delivery() }],
    ["POST", "/delete", owner],
  ] as const) {
    const [locked, gone] = [
      await server.call(method, `/api/requests/${id}${path}`, sent),
      await server.call(method, `/api/requests/${deleted}${path}`, sent),
    ];
    assert.deepEqual(locked, gone, path);
    assert.equal(locked.status, path === "/delete" ? 200 : 404, path);
  }
  assert.equal(
    (await server.call("POST", `/api/files/${fileId}/download`, owner)).status,
    404,
  );

  // Its files move out of the reach of the bucket's own rule, one a run, unchanged.
  await sweep(server.deps, 50);
  assert.deepEqual(await inBucket(server, id), [1, 1]);
  await sweep(server.deps, 50);
  assert.deepEqual(await inBucket(server, id), [0, 2]);
  const kept = await fetch(
    await server.storage.downloadUrl(`held/${id}/${fileId}`, 60),
  );
  assert.deepEqual(new Uint8Array(await kept.arrayBuffer()), body);

  // Past its link's time, its files' time, the last download's six hours, and a takedown.
  server.advance(HELD_MS - 1);
  await server.db.batch(takedownStatements(id, server.deps.now()));
  await assert.rejects(
    act(server, id, "take down"),
    /locked for the police: to end that .* use --release/,
  );
  await sweep(server.deps, 50);
  assert.deepEqual(await inBucket(server, id), [0, 2]);
  const row = await request(server, id);
  assert.ok(row?.["sealed_note"] instanceof Uint8Array);

  // No notice was recorded: it all goes once the lock ends, 30 days after the report.
  server.advance(1);
  assert.deepEqual(await sweep(server.deps, 50), { removed: 2, failed: 0 });
  assert.deepEqual(await inBucket(server, id), [0, 0]);
  await sweep(server.deps, 50);
  assert.equal(await request(server, id), undefined); // 30 days deleted: its rows go too
  assert.deepEqual(server.errors, []);
});

test("shared files are locked the same way, and their sharer cannot delete them", async () => {
  const server = acting();
  const sharer = await newSharer();
  const manage = { manageToken: sharer.manageToken64 };
  const id = await createShare(server, sharer);
  await sendFile(
    server,
    id,
    sharer,
    randomBytes(500),
    "file.bin",
    delivery(),
    sharer.manageToken64,
  );
  assert.equal(
    (await server.call("POST", `/api/requests/${id}/finish`, manage)).status,
    200,
  );
  await report(server, id, "child-abuse");
  assert.equal(
    (await server.call("POST", `/api/requests/${id}/delete`, manage)).status,
    200,
  );
  await sweep(server.deps, 50);
  assert.deepEqual(await inBucket(server, id), [0, 1]);
  assert.deepEqual(server.errors, []);
});

test("a delete already under way when the lock falls deletes nothing", async () => {
  const db = newServer().db;
  let lock: Statement[] = [];
  const server = newServer(
    defaultPlan,
    {},
    {
      // The lock falls between the call's check of the request and its delete.
      db: {
        async batch(statements) {
          if (
            statements.some(({ text }) =>
              text.includes("SET state = 'deleted'"),
            )
          )
            await db.batch(lock);
          return db.batch(statements);
        },
      },
    },
  );
  const requester = await newRequester();
  const owner = { ownerToken: requester.ownerToken64 };
  for (const [path, more] of [
    ["remove", (fileId: string) => ({ fileIds: [fileId] })],
    ["delete", () => ({})],
  ] as const) {
    const free = await filled(server, requester);
    const { id, fileId } = await filled(server, requester);
    lock = [];
    const call = (to: string, file: string) =>
      server.call("POST", `/api/requests/${to}/${path}`, {
        ...owner,
        ...more(file),
      });
    assert.equal((await call(free.id, free.fileId)).status, 200);
    assert.deepEqual(await inBucket(server, free.id), [0, 0]); // positive control
    const now = server.deps.now();
    lock = lockStatements(id, now, now + HELD_MS);
    await call(id, fileId);
    assert.deepEqual(await inBucket(server, id), [1, 0], path);
    assert.ok((await request(server, id))?.["held_until"], path);
  }
  assert.deepEqual(server.errors, []);
});

test("once the police are told, the files are kept 21 days after that day, or to the day given, then deleted", async () => {
  const server = acting();
  const requester = await newRequester();
  const told = await filled(server, requester);
  const ordered = await filled(server, requester);
  const released = await filled(server, requester);
  const locks = [told, ordered, released];
  for (const { id } of locks) await report(server, id, "child-abuse");
  // Told 25 days in: 21 days after that is past the 30 of a lock without a notice.
  server.advance(25 * DAY);
  for (let i = 0; i < locks.length; i++) await sweep(server.deps, 50);
  const noticed = day(server.deps.now());
  for (const { id } of locks) {
    assert.deepEqual(await inBucket(server, id), [0, 1]);
    assert.match(
      await act(server, id, "--notified", noticed),
      new RegExp(`police notice of ${noticed}`),
    );
  }
  const lastDay = Date.parse(noticed) + 21 * DAY;
  await act(server, ordered.id, "--until", day(lastDay + 40 * DAY));
  // Released now: its files go with the next sweep.
  await act(server, released.id, "--release");
  assert.deepEqual(await sweep(server.deps, 50), { removed: 1, failed: 0 });
  assert.deepEqual(await inBucket(server, released.id), [0, 0]);
  await assert.rejects(act(server, released.id, "--release"), /not locked/);

  // To the end of the 21st day after it, anywhere in the world (UTC-12 is the last).
  server.advance(lastDay + 1.5 * DAY - 1 - server.deps.now());
  await sweep(server.deps, 50);
  assert.deepEqual(await inBucket(server, told.id), [0, 1]);
  // Its report outlives a lock, though its own days are over.
  assert.equal(
    (
      await rows(
        server.db,
        sql(`SELECT id FROM reports WHERE request_id = ?`, told.id),
      )
    ).length,
    1,
  );
  server.advance(0.5 * DAY + 1);
  await sweep(server.deps, 50);
  assert.deepEqual(await inBucket(server, told.id), [0, 0]);
  assert.deepEqual(await inBucket(server, ordered.id), [0, 1]);
  server.advance(40 * DAY);
  await sweep(server.deps, 50);
  assert.deepEqual(await inBucket(server, ordered.id), [0, 0]);
  assert.deepEqual(server.errors, []);
});

test("a lock keeps its rows and reports, however old, until it ends", async () => {
  const server = acting();
  const requester = await newRequester();
  const { id } = await filled(server, requester);
  const plain = await filled(server, requester);
  await report(server, id, "child-abuse");
  await report(server, plain.id, "malware");
  // One with no files has only its rows to keep.
  const empty = await createRequest(server, requester);
  await report(server, empty, "child-abuse");
  const last = day(server.deps.now() + 400 * DAY);
  for (const locked of [id, empty]) await act(server, locked, "--until", last);
  server.advance(2 * HOUR);
  await sweep(server.deps, 50);
  server.advance(399 * DAY);
  await sweep(server.deps, 50);
  const reports = await rows(
    server.db,
    sql(`SELECT request_id FROM reports ORDER BY rowid`),
  );
  assert.deepEqual(
    reports.map((row) => row["request_id"]),
    [id, empty],
  );
  assert.ok(await request(server, empty));
  assert.equal(await request(server, plain.id), undefined); // positive control
  assert.ok((await request(server, id))?.["sealed_note"]);
  assert.deepEqual(await inBucket(server, id), [0, 1]);
  server.advance(3 * DAY);
  await sweep(server.deps, 50);
  await sweep(server.deps, 50);
  assert.equal(await request(server, id), undefined);
  assert.deepEqual(
    await rows(server.db, sql(`SELECT request_id FROM reports`)),
    [],
  );
  assert.deepEqual(server.errors, []);
});

test("a locked file is taken from files/ only once its copy is whole, and a lock that ends meanwhile leaves none", async () => {
  const server = acting();
  const requester = await newRequester();
  const { id, fileId } = await filled(server, requester);
  const other = await filled(server, requester);
  await report(server, id, "child-abuse");
  const { storage } = server;
  const held = async () =>
    (
      await rows(server.db, sql(`SELECT held FROM files WHERE id = ?`, fileId))
    )[0]?.["held"];

  await moveHeld({
    ...server.deps,
    storage: {
      ...storage,
      copy: () => Promise.reject(new StorageError("copy: status 500")),
    },
  });
  assert.deepEqual([await inBucket(server, id), await held()], [[1, 0], 0]);
  await moveHeld({
    ...server.deps,
    storage: {
      ...storage,
      size: async (key) => ((await storage.size(key)) ?? 0) - 1,
    },
  });
  assert.deepEqual([(await inBucket(server, id))[0], await held()], [1, 0]);
  assert.equal(server.errors.length, 2);

  // The lock ends, and its files are marked and removed, while the copy is being made.
  await moveHeld({
    ...server.deps,
    storage: {
      ...storage,
      copy: async (from, to, size) => {
        await storage.copy(from, to, size);
        await act(server, id, "--release");
        assert.deepEqual(await sweep(server.deps, 50), {
          removed: 1,
          failed: 0,
        });
        await storage.copy(`files/${other.id}/${other.fileId}`, to, size);
      },
    },
  });
  assert.deepEqual(await inBucket(server, id), [0, 0]);
  assert.equal(server.errors.length, 2);
});

test("the operator is reminded once a day of locks a day old with no notice, until one is recorded", async () => {
  const sent: { subject: string; text: string }[] = [];
  let failing = false;
  const server = newServer(
    ACTING,
    {},
    {
      alert: (subject, text) => {
        if (failing) return Promise.reject(new Error("not sent"));
        if (!subject.startsWith("URGENT")) sent.push({ subject, text });
        return Promise.resolve();
      },
    },
  );
  const requester = await newRequester();
  const a = await createRequest(server, requester);
  const b = await createRequest(server, requester);
  await report(server, a, "child-abuse");
  server.advance(DAY - 1);
  await report(server, b, "child-abuse");
  await sweep(server.deps, 50);
  assert.equal(sent.length, 0); // the report's own email is a day old at most

  server.advance(1);
  failing = true;
  await sweep(server.deps, 50);
  failing = false;
  assert.equal(server.errors.length, 1);
  await sweep(server.deps, 50); // tried again, as the first could not be sent
  await sweep(server.deps, 50);
  assert.equal(sent.length, 1);
  assert.match(sent[0]?.subject ?? "", /^Waiting for you: 1 locked/);
  assert.ok(sent[0]?.text.includes(a) && !sent[0].text.includes(b));

  server.advance(DAY);
  await sweep(server.deps, 50);
  assert.match(sent[1]?.subject ?? "", /^Waiting for you: 2 locked/);
  for (const id of [a, b])
    await act(server, id, "--notified", day(server.deps.now()));
  server.advance(DAY);
  await sweep(server.deps, 50);
  assert.equal(sent.length, 2);
});

test("a saved copy holds the records and the files as they are, and the link's key opens them", async () => {
  const server = acting();
  const requester = await newRequester();
  const plaintext = randomBytes(70_000);
  const id = await createRequest(server, requester);
  const first = await sendFile(server, id, requester, plaintext, "a photo.jpg");
  const second = await sendFile(server, id, requester, randomBytes(10));
  await report(server, id, "child-abuse");
  await sweep(server.deps, 50); // one file is under held/, the other still under files/
  assert.deepEqual(await inBucket(server, id), [1, 1]);

  const parent = mkdtempSync(join(tmpdir(), "almond-export-"));
  try {
    const directory = join(parent, "copy");
    assert.equal(
      await exportRequest(server.db, server.storage, id, directory),
      2,
    );
    const records = JSON.parse(
      readFileSync(join(directory, "records.json"), "utf8"),
    ) as {
      requests: { sealed_note: string }[];
      files: { id: string; card: string }[];
      reports: { reason: string }[];
      saved: Record<string, { sha256: string; bytes: number }>;
    };
    for (const { fileId, body } of [first, second]) {
      const saved = new Uint8Array(
        readFileSync(join(directory, `${fileId}.age`)),
      );
      assert.deepEqual(saved, new Uint8Array(body));
      assert.deepEqual(records.saved[fileId], {
        sha256: createHash("sha256").update(body).digest("hex"),
        bytes: body.length,
      });
    }
    assert.equal(records.reports[0]?.reason, "child-abuse");
    // With the link's secret, as the police would have from whoever holds the full link.
    const hex = (text: string) => new Uint8Array(Buffer.from(text, "hex"));
    const note = openNote(
      hex(records.requests[0]?.sealed_note ?? ""),
      requester.sender.noteKey,
      requester.recipient,
    );
    assert.equal(note.name, "Q4 receipts");
    const card = records.files.find((file) => file.id === first.fileId)?.card;
    const opened = await openCard(
      hex(card ?? ""),
      requester.identity,
      requester.sender.uploadKey,
    );
    assert.equal(opened.name, "a photo.jpg");
    const file = new Blob([
      readFileSync(join(directory, `${first.fileId}.age`)),
    ]);
    const body = await decryptBody(file.stream(), requester.identity, opened);
    assert.deepEqual(
      new Uint8Array(await new Response(body).arrayBuffer()),
      plaintext,
    );
    // Never over something that is there.
    await assert.rejects(
      exportRequest(server.db, server.storage, id, directory),
      /EEXIST/,
    );
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("the tools take one action at most, and only days that make sense", async () => {
  const id = `-U${"A".repeat(20)}`;
  assert.deepEqual(takedownArgs([id]), {
    action: "take down",
    value: "",
    positionals: [id],
  });
  assert.deepEqual(takedownArgs(["dir", "--notified", "2026-12-22", id]), {
    action: "--notified",
    value: "2026-12-22",
    positionals: ["dir", id],
  });
  for (const args of [
    [id, "--keep", "--hold"],
    [id, "--notified"],
    [id, "--export", ""],
  ])
    assert.equal(takedownArgs(args), undefined, args.join(" "));
  // A word that is no action is never taken for one, nor dropped: the tools then see one argument too many.
  assert.deepEqual(takedownArgs([id, "--kepp"])?.positionals, [id, "--kepp"]);

  const server = newServer();
  const requester = await newRequester();
  const { id: locked } = await filled(server, requester);
  await assert.rejects(act(server, locked, "--release"), /not locked/);
  assert.match(await act(server, locked, "--hold"), /locked for the police/);
  const now = server.deps.now();
  for (const [action, value] of [
    ["--notified", day(now - 23 * DAY)],
    ["--notified", day(now + 2 * DAY)],
    ["--notified", "2026-02-30"],
    ["--notified", "22/12/2026"],
    ["--until", day(now - DAY)],
    ["--until", "soon"],
  ] as const)
    await assert.rejects(
      act(server, locked, action, value),
      /that day is not|write the day as/,
      `${action} ${value}`,
    );
  assert.match(
    await act(server, locked, "--status"),
    /no police notice recorded; files usable: 0; in the bucket: 1; reports: 0$/,
  );
});
