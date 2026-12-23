// A takedown (takedown.ts; D57): every use of the request ends at once, the sweep empties the bucket, the
// bytes are counted once however often it runs, and its reports stay. Run on node:sqlite and on D1.
//
// Seen failing on 2026-12-18: with the request's deleted_at left unset ("ends every use": the sender
// still opened it); with the files left unmarked ("ends every use": the bucket kept them); with a plain
// INSERT ("again": the run after a partial one failed on the usage key); with deleted_at overwritten
// ("again": the owner's time was replaced); and with any path taken as a link ("only a request"). With
// HAVING alone left out nothing fails: the empty sum is NULL, which usage.bytes refuses and OR IGNORE
// drops; with OR IGNORE left out too, "again" fails. And selfhost/takedown.ts: with DATABASE ignored (both
// of its tests), with the link printed ("prints only its id"), with --status ignored (the same), and
// with openSqlite's wait left out ("waits": the database is locked). On 2026-12-19, with parseArgs back
// in either tool ("a dash": "Unknown option '-U'"). On 2026-12-22, "locks a link": with the tool ending well
// when it was refused.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { defaultPlan } from "../src/plan.ts";
import { rows, sql, type Row } from "../src/sql.ts";
import { openSqlite } from "../src/sqlite.ts";
import { sweep } from "../src/sweep.ts";
import {
  requestIdFrom,
  statusStatement,
  takedownStatements,
} from "../src/takedown.ts";
import {
  backend,
  createRequest,
  delivery,
  newRequester,
  newServer,
  randomBytes,
  sendFile,
  type Server,
  uploadsUnder,
} from "./helpers.ts";

const status = async (server: Server, id: string): Promise<Row | undefined> =>
  (await rows(server.db, statusStatement(id)))[0];

const takedown = (server: Server, id: string) =>
  server.db.batch(takedownStatements(id, server.deps.now()));

async function deleted(server: Server, id: string) {
  const found = await rows(
    server.db,
    sql(
      `SELECT count(*) AS records, coalesce(sum(bytes), 0) AS bytes FROM usage
       WHERE type = 'bytes_deleted' AND request_id = ?`,
      id,
    ),
  );
  return {
    records: Number(found[0]?.["records"]),
    bytes: Number(found[0]?.["bytes"]),
  };
}

const report = {
  reason: "phishing",
  details: "It asks for a photo of my bank card.",
  email: "",
  name: "Your bank",
  message: "Upload your card.",
};

test("a takedown ends every use of a request at once, and the sweep then empties the bucket", async () => {
  const server = newServer();
  const requester = await newRequester();
  const id = await createRequest(server, requester);
  const owner = { ownerToken: requester.ownerToken64 };
  const sent = await sendFile(server, id, requester, randomBytes(300));
  await sendFile(server, id, requester, randomBytes(400));
  const started = await server.call("POST", `/api/requests/${id}/files`, {
    size: 10,
    deliveryId: delivery(),
  });
  assert.equal(started.status, 201);
  assert.equal(
    (await server.call("POST", `/api/requests/${id}/report`, report)).status,
    200,
  );
  // Positive controls: the request works, and its files are in the bucket.
  assert.equal((await server.call("GET", `/api/requests/${id}`)).status, 200);
  assert.equal(
    (await server.call("POST", `/api/requests/${id}/list`, owner)).status,
    200,
  );
  assert.equal((await server.storage.list(`files/${id}/`)).length, 2);
  assert.equal((await uploadsUnder(`files/${id}/`)).length, 1);

  await takedown(server, id);

  for (const [method, path, body] of [
    ["GET", `/api/requests/${id}`, undefined],
    ["POST", `/api/requests/${id}/list`, owner],
    ["POST", `/api/requests/${id}/files`, { size: 10, deliveryId: delivery() }],
    ["POST", `/api/files/${sent.fileId}/download`, owner],
  ] as const) {
    const reply = await server.call(method, path, body);
    assert.equal(reply.status, 404, `${method} ${path}`);
    assert.equal(reply.body.error, "not-found", `${method} ${path}`);
  }
  const now = await status(server, id);
  assert.equal(Number(now?.["deleted_at"]), server.deps.now());
  assert.equal(Number(now?.["usable"]), 0);
  assert.equal(Number(now?.["in_bucket"]), 3);
  assert.equal(Number(now?.["reports"]), 1);

  assert.deepEqual(await sweep(server.deps, 50), { removed: 3, failed: 0 });
  assert.deepEqual(await server.storage.list(`files/${id}/`), []);
  assert.deepEqual(await uploadsUnder(`files/${id}/`), []);
  assert.equal(Number((await status(server, id))?.["in_bucket"]), 0);
  assert.deepEqual(server.errors, []);
});

test("a takedown again, after a part of one, or after the owner's delete, changes nothing more", async () => {
  const server = newServer();
  const requester = await newRequester();
  const id = await createRequest(server, requester);
  const a = await sendFile(server, id, requester, randomBytes(300));
  const b = await sendFile(server, id, requester, randomBytes(500));
  // Its first two statements only, as if the last had not been applied; then all of it, twice.
  await server.db.batch(takedownStatements(id, server.deps.now()).slice(0, 2));
  assert.equal(Number((await status(server, id))?.["usable"]), 2); // the last was not run
  const at = server.deps.now();
  server.advance(60_000);
  await takedown(server, id);
  await takedown(server, id);
  assert.deepEqual(await deleted(server, id), {
    records: 1,
    bytes: a.body.length + b.body.length,
  });
  assert.equal(Number((await status(server, id))?.["deleted_at"]), at);
  assert.equal(Number((await status(server, id))?.["usable"]), 0);

  // Deleted by its owner first: the owner's time stays, and nothing more is counted.
  const other = await createRequest(server, requester);
  const c = await sendFile(server, other, requester, randomBytes(200));
  const ownerDeleted = await server.call(
    "POST",
    `/api/requests/${other}/delete`,
    { ownerToken: requester.ownerToken64 },
  );
  assert.equal(ownerDeleted.status, 200);
  const deletedAt = Number((await status(server, other))?.["deleted_at"]);
  assert.ok(deletedAt > 0); // positive control
  server.advance(60_000);
  await takedown(server, other);
  assert.equal(
    Number((await status(server, other))?.["deleted_at"]),
    deletedAt,
  );
  assert.deepEqual(await deleted(server, other), {
    records: 1,
    bytes: c.body.length,
  });

  // No files: nothing is counted.
  const empty = await createRequest(server, requester);
  await takedown(server, empty);
  assert.ok(Number((await status(server, empty))?.["deleted_at"]) > 0); // positive control
  assert.deepEqual(await deleted(server, empty), { records: 0, bytes: 0 });
  assert.deepEqual(server.errors, []);
});

test("only a request link, an inbox link, a share link or an id is taken, and never what follows #", () => {
  const id = "AbCdEfGhIjKlMnOpQrSt_-";
  assert.equal(requestIdFrom(id), id);
  assert.equal(requestIdFrom(`https://example.app/r/${id}#key-part`), id);
  assert.equal(requestIdFrom(`  https://example.app/o/${id}#secret  `), id);
  assert.equal(requestIdFrom(`https://example.app/s/${id}#secret`), id);
  for (const bad of [
    "",
    "AbCdEf",
    `${id}x`,
    `https://example.app/x/${id}`,
    `https://example.app/r/${id}/more`,
    `https://example.app/report#${id}`,
    `https://example.app/?r=${id}`,
    `${id} ${id}`,
  ])
    assert.throws(
      () => requestIdFrom(bad),
      /takedown: give a request link/,
      bad,
    );
  assert.throws(() => takedownStatements("x'; DROP TABLE requests; --", 0));
  assert.throws(() => statusStatement("../.."));
});

const SELFHOST = fileURLToPath(
  new URL("../../../selfhost/takedown.ts", import.meta.url),
);
const HOSTED = fileURLToPath(
  new URL("../../../scripts/takedown.ts", import.meta.url),
);
const onSqlite = {
  skip:
    backend === "d1" ? "a self-hosted instance keeps them in SQLite" : false,
};
const tool = (database: string, ...args: string[]) =>
  spawnSync(process.execPath, [SELFHOST, ...args], {
    encoding: "utf8",
    env: { ...process.env, DATABASE: database },
  });

/** A server on a database file in a new directory, which `run` removes after. */
async function onFile(run: (server: Server, file: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "almond-takedown-"));
  const file = join(dir, "almondtransfer.sqlite");
  const db = openSqlite(file);
  try {
    await run(newServer(defaultPlan, {}, { db }), file);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test(
  "selfhost/takedown.ts takes a request down from its link, and prints only its id",
  onSqlite,
  () =>
    onFile(async (server, file) => {
      const requester = await newRequester();
      const id = await createRequest(server, requester);
      await sendFile(server, id, requester, randomBytes(300));

      const checked = tool(file, id, "--status");
      assert.equal(checked.status, 0, checked.stderr);
      assert.equal(
        checked.stdout,
        `${id}: not deleted; files usable: 1; in the bucket: 1; reports: 0\n`,
      );
      assert.equal(
        (await server.call("GET", `/api/requests/${id}`)).status,
        200,
      );

      const done = tool(file, `https://example.app/o/${id}#FRAGMENT-MARKER`);
      assert.equal(done.status, 0, done.stderr);
      assert.match(
        done.stdout,
        /^[\w-]{22}: deleted \S+Z; files usable: 0; in the bucket: 1 \(the sweep removes them within minutes\); reports: 0\n$/,
      );
      assert.ok(done.stdout.startsWith(`${id}: `));
      assert.ok(!(done.stdout + done.stderr).includes("FRAGMENT-MARKER"));
      assert.equal(
        (await server.call("GET", `/api/requests/${id}`)).status,
        404,
      );
      assert.deepEqual(await sweep(server.deps, 50), { removed: 1, failed: 0 });
      assert.deepEqual(await server.storage.list(`files/${id}/`), []);

      const refused = tool(file, `https://example.app/report#${id}`);
      assert.equal(refused.status, 1);
      assert.match(refused.stderr, /takedown: give a request link or its id/);
      assert.equal(tool(file).status, 2);
      assert.deepEqual(server.errors, []);
    }),
);

test(
  "selfhost/takedown.ts locks a link, notes the police notice, saves a copy and ends the lock (D73)",
  onSqlite,
  () =>
    onFile(async (server, file) => {
      const requester = await newRequester();
      const id = await createRequest(server, requester);
      const { fileId, body } = await sendFile(
        server,
        id,
        requester,
        randomBytes(300),
      );
      const says = (args: string[], pattern: RegExp) => {
        const done = tool(file, id, ...args);
        assert.equal(done.status, 0, done.stderr);
        assert.match(done.stdout, pattern);
      };
      says(["--hold"], /: locked for the police, .*, no police notice/);
      assert.equal(
        (await server.call("GET", `/api/requests/${id}`)).status,
        404,
      );
      const refused = tool(file, id);
      assert.equal(refused.status, 1);
      assert.match(refused.stderr, /nothing changed, as it is locked/);

      const today = new Date().toISOString().slice(0, 10);
      says(["--notified", today], new RegExp(`police notice of ${today}; `));
      const copy = join(dirname(file), "copy");
      says(["--export", copy], /\nsaved its records and 1 files\n$/);
      assert.deepEqual(
        new Uint8Array(readFileSync(join(copy, `${fileId}.age`))),
        new Uint8Array(body),
      );
      says(["--release"], /: deleted .*; in the bucket: 1 \(the sweep/);
      // The tool goes by the real time, and this server's clock has stood still since the test began.
      server.advance(60_000);
      assert.deepEqual(await sweep(server.deps, 50), { removed: 1, failed: 0 });
      assert.deepEqual(server.errors, []);

      // Two actions, or a day left out: nothing is done, and it says how to ask.
      const other = await createRequest(server, requester);
      for (const args of [["--keep", "--hold"], ["--until"], ["--kepp"]]) {
        const wrong = tool(file, other, ...args);
        assert.equal(wrong.status, 2, args.join(" "));
        assert.match(wrong.stderr, /^usage: /);
      }
      assert.equal(
        (await server.call("GET", `/api/requests/${other}`)).status,
        200,
      );
    }),
);

test(
  "both tools take an id that starts with a dash, before or after --status",
  onSqlite,
  () =>
    onFile((server, file) => {
      // Ids are random, so one in 64 starts with "-", which an option parser takes for an option.
      const dashed = `-U${"A".repeat(20)}`;
      assert.equal(requestIdFrom(dashed), dashed);
      for (const args of [
        [dashed, "--status"],
        ["--status", dashed],
      ]) {
        const checked = tool(file, ...args);
        assert.equal(checked.status, 0, checked.stderr);
        assert.equal(
          checked.stdout,
          `${dashed}: no such request, or its records are already purged\n`,
        );
      }
      // The hosted tool, with no token: it stops at the token, after reading its arguments.
      const hosted = (...args: string[]) =>
        spawnSync(process.execPath, [HOSTED, ...args], {
          encoding: "utf8",
          env: { ...process.env, CLOUDFLARE_API_TOKEN: "" },
        });
      const read = hosted("instance", "name", dashed, "--status");
      assert.equal(read.status, 1);
      assert.match(read.stderr, /takedown: CLOUDFLARE_API_TOKEN is not set/);
      // Positive control: arguments it cannot use stop it earlier, with its usage line.
      const short = hosted("instance", dashed);
      assert.equal(short.status, 2);
      assert.match(short.stderr, /^usage: node scripts\/takedown\.ts /);
      assert.deepEqual(server.errors, []);
      return Promise.resolve();
    }),
);

test(
  "selfhost/takedown.ts waits for the app's own write to finish",
  onSqlite,
  () =>
    onFile(async (server, file) => {
      const id = await createRequest(server, await newRequester());
      // Another process holds the write lock for a moment, as the app does while it writes.
      const holder = spawn(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import { DatabaseSync } from "node:sqlite";
         const db = new DatabaseSync(${JSON.stringify(file)});
         db.exec("BEGIN IMMEDIATE");
         console.log("locked");
         setTimeout(() => { db.exec("COMMIT"); db.close(); }, 700);`,
        ],
        { stdio: ["ignore", "pipe", "inherit"] },
      );
      const ended = new Promise((resolve) => holder.once("exit", resolve));
      await new Promise((resolve) => holder.stdout.once("data", resolve));
      // Positive control: the lock is held, and a write that does not wait is refused.
      const other = new DatabaseSync(file);
      assert.throws(() => {
        other.exec("BEGIN IMMEDIATE");
      }, /locked/);
      other.close();

      const done = tool(file, id);
      assert.equal(done.status, 0, done.stderr);
      assert.match(done.stdout, /: deleted /);
      assert.equal(await ended, 0);
      assert.equal(
        (await server.call("GET", `/api/requests/${id}`)).status,
        404,
      );
    }),
);
