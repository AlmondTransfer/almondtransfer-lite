// The sweep (sweep.ts) against a real bucket, on node:sqlite and on D1 (scripts/test-unit.ts): C6, what
// it keeps until its time, and what it costs to run.
//
// Seen failing on 2026-12-18:
// - "expired files": with the sweep not marking expired files.
// - "a delete": with a delete removing every file at once.
// - "no downloads left": with no time allowed after the last download.
// - "an upload never finished": with closed requests' uploads left running.
// - "rows are purged": with rows purged at once; with usage records removed without their totals; and
//   (since D47, when a trigger keeps the totals) with that trigger adding nothing.
// - "the bucket refuses": with one refusal stopping the run.
// - "each statement": with files_by_event left out of the migration (the usage insert scanned every
//   file through files_by_request; an earlier version of the check missed that). Leaving out
//   files_complete_by_expiry still passes: files_by_expiry (0002) serves the query, though it also
//   reads the files already deleted.
// - "each statement" (2026-12-22): with each of notices.ts's statements reading a whole table.
// - "gone quiet" (2026-12-21): with the sweep leaving quiet uploads, as before; and with part URLs not
//   noted as the sender's activity (the one at work was cancelled too).
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultPlan } from "../src/plan.ts";
import { toMove, waiting } from "../src/held.ts";
import { forgetStatement, toTell } from "../src/notices.ts";
import { notGone } from "../src/remove.ts";
import { rows, sql, type Statement } from "../src/sql.ts";
import { StorageError } from "../src/storage.ts";
import { markStatements, purgeStatements, sweep } from "../src/sweep.ts";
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

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

async function files(server: Server, id: string) {
  return (
    await rows(
      server.db,
      sql(
        `SELECT id, state, gone_at IS NOT NULL AS gone FROM files WHERE request_id = ? ORDER BY id`,
        id,
      ),
    )
  ).map((row) => ({
    id: row["id"],
    state: row["state"],
    gone: Number(row["gone"]),
  }));
}

async function deletedBytes(server: Server, id: string): Promise<number> {
  const [row] = await rows(
    server.db,
    sql(
      `SELECT coalesce(sum(bytes), 0) AS bytes FROM usage WHERE type = 'bytes_deleted' AND request_id = ?`,
      id,
    ),
  );
  return Number(row?.["bytes"]);
}

test("expired files leave the bucket, and their bytes count as deleted (C6)", async () => {
  const server = newServer();
  const requester = await newRequester();
  const id = await createRequest(server, requester, { expiresIn: 600 });
  const a = await sendFile(server, id, requester, randomBytes(100));
  const b = await sendFile(server, id, requester, randomBytes(70000));
  assert.equal((await server.storage.list(`files/${id}/`)).length, 2);

  // Kept until their time: a run now removes nothing.
  assert.deepEqual(await sweep(server.deps, 50), { removed: 0, failed: 0 });
  assert.equal((await server.storage.list(`files/${id}/`)).length, 2);

  server.advance(10 * MINUTE + 1);
  assert.deepEqual(await sweep(server.deps, 50), { removed: 2, failed: 0 });
  assert.deepEqual(await server.storage.list(`files/${id}/`), []);
  assert.deepEqual(
    (await files(server, id)).map(({ state, gone }) => [state, gone]),
    [
      ["deleted", 1],
      ["deleted", 1],
    ],
  );
  assert.equal(await deletedBytes(server, id), a.body.length + b.body.length);
  // The request's sealed name and message are gone; its inbox still says it has ended.
  const [request] = await rows(
    server.db,
    sql(`SELECT sealed_note FROM requests WHERE id = ?`, id),
  );
  assert.equal(request?.["sealed_note"], null);
  const listed = await server.call("POST", `/api/requests/${id}/list`, {
    ownerToken: requester.ownerToken64,
  });
  assert.equal(listed.status, 410);
  // A second run finds nothing to do and counts nothing twice.
  assert.deepEqual(await sweep(server.deps, 50), { removed: 0, failed: 0 });
  assert.equal(await deletedBytes(server, id), a.body.length + b.body.length);
  assert.deepEqual(server.errors, []);
});

test("a delete removes a few files at once, and the sweep the rest (C6)", async () => {
  const server = newServer({ ...defaultPlan, removeAtOnce: 2 });
  const requester = await newRequester();
  const id = await createRequest(server, requester);
  for (let i = 0; i < 4; i++)
    await sendFile(server, id, requester, randomBytes(100 + i));
  const started = await server.call("POST", `/api/requests/${id}/files`, {
    size: 10,
    deliveryId: delivery(),
  });
  assert.equal(started.status, 201);
  assert.equal((await server.storage.list(`files/${id}/`)).length, 4);
  assert.equal((await uploadsUnder(`files/${id}/`)).length, 1);

  const owner = { ownerToken: requester.ownerToken64 };
  assert.equal(
    (await server.call("POST", `/api/requests/${id}/delete`, owner)).status,
    200,
  );
  const now = await files(server, id);
  assert.equal(now.filter((file) => file.gone).length, 2);
  assert.ok(now.every((file) => file.state === "deleted"));
  const left = (await server.storage.list(`files/${id}/`)).length;
  assert.ok(left >= 2 && left <= 3, String(left));

  assert.deepEqual(await sweep(server.deps, 50), { removed: 3, failed: 0 });
  assert.deepEqual(await server.storage.list(`files/${id}/`), []);
  assert.deepEqual(await uploadsUnder(`files/${id}/`), []);
  assert.ok((await files(server, id)).every((file) => file.gone));
  assert.deepEqual(server.errors, []);
});

test("a file with no downloads left goes once its last download has had time to finish", async () => {
  const server = newServer();
  const requester = await newRequester();
  const id = await createRequest(server, requester, { downloadsPerFile: 1 });
  const used = await sendFile(server, id, requester, randomBytes(300));
  const unused = await sendFile(server, id, requester, randomBytes(400));
  const download = await server.call(
    "POST",
    `/api/files/${used.fileId}/download`,
    { ownerToken: requester.ownerToken64 },
  );
  assert.equal(download.status, 200);
  assert.equal(download.body.downloadsLeft, 0);

  const grace = defaultPlan.drainedGraceSeconds * 1000;
  server.advance(grace - 1);
  await sweep(server.deps, 50);
  assert.equal((await server.storage.list(`files/${id}/`)).length, 2);

  server.advance(1);
  assert.deepEqual(await sweep(server.deps, 50), { removed: 1, failed: 0 });
  assert.deepEqual(await server.storage.list(`files/${id}/`), [
    `files/${id}/${unused.fileId}`,
  ]);
  assert.equal(await deletedBytes(server, id), used.body.length);
  assert.deepEqual(server.errors, []);
});

test("an upload never finished is cancelled once its link stops taking files", async () => {
  const server = newServer();
  const requester = await newRequester();
  const ending = await createRequest(server, requester, { expiresIn: 600 });
  const closing = await createRequest(server, requester);
  const open = await createRequest(server, requester);
  for (const id of [ending, closing, open]) {
    const started = await server.call("POST", `/api/requests/${id}/files`, {
      size: 10,
      deliveryId: delivery(),
    });
    assert.equal(started.status, 201);
    assert.equal((await uploadsUnder(`files/${id}/`)).length, 1);
  }
  assert.equal(
    (
      await server.call("POST", `/api/requests/${closing}/close`, {
        ownerToken: requester.ownerToken64,
      })
    ).status,
    200,
  );
  server.advance(10 * MINUTE);
  assert.deepEqual(await sweep(server.deps, 50), { removed: 2, failed: 0 });
  for (const id of [ending, closing]) {
    assert.deepEqual(await uploadsUnder(`files/${id}/`), []);
    assert.deepEqual(
      (await files(server, id)).map(({ state, gone }) => [state, gone]),
      [["aborted", 1]],
    );
  }
  // The open request's upload goes on.
  assert.equal((await uploadsUnder(`files/${open}/`)).length, 1);
  assert.deepEqual(
    (await files(server, open)).map(({ state, gone }) => [state, gone]),
    [["uploading", 0]],
  );
  assert.deepEqual(server.errors, []);
});

test("an upload whose sender has gone quiet is cancelled, which frees its place; one still at work goes on (D68)", async () => {
  const server = newServer();
  const requester = await newRequester();
  const quiet = await createRequest(server, requester, { maxFiles: 1 });
  const busy = await createRequest(server, requester, { maxFiles: 1 });
  const start = (id: string) =>
    server.call("POST", `/api/requests/${id}/files`, {
      size: 10,
      deliveryId: delivery(),
    });
  const left = async (id: string) =>
    (await server.call("GET", `/api/requests/${id}`)).body.filesLeft;
  assert.equal((await start(quiet)).status, 201);
  const working = await start(busy);
  assert.equal(await left(quiet), 0);

  // The one at work asks for part URLs every 20 minutes, the other never again.
  const quietAfter = defaultPlan.quietUploadSeconds * 1000;
  for (let passed = 0; passed < quietAfter - 1;) {
    const step = Math.min(20 * MINUTE, quietAfter - 1 - passed);
    server.advance(step);
    passed += step;
    const parts = await server.call(
      "POST",
      `/api/files/${working.body.fileId as string}/parts`,
      { uploadToken: working.body.uploadToken, first: 1, count: 1 },
    );
    assert.equal(parts.status, 200);
  }
  assert.deepEqual(await sweep(server.deps, 50), { removed: 0, failed: 0 });
  server.advance(1);
  assert.deepEqual(await sweep(server.deps, 50), { removed: 1, failed: 0 });
  assert.deepEqual(
    (await files(server, quiet)).map(({ state, gone }) => [state, gone]),
    [["aborted", 1]],
  );
  assert.deepEqual(await uploadsUnder(`files/${quiet}/`), []);
  assert.deepEqual(
    (await files(server, busy)).map(({ state, gone }) => [state, gone]),
    [["uploading", 0]],
  );
  assert.equal((await uploadsUnder(`files/${busy}/`)).length, 1);
  assert.equal(await left(quiet), 1);
  await sendFile(server, quiet, requester, randomBytes(10));
  assert.deepEqual(server.errors, []);
});

test("rows are purged after their days, reports after theirs, and usage keeps its daily totals", async () => {
  const server = newServer();
  const requester = await newRequester();
  const id = await createRequest(server, requester, { expiresIn: 600 });
  await sendFile(server, id, requester, randomBytes(500));
  const reported = await server.call("POST", `/api/requests/${id}/report`, {
    reason: "phishing",
    details: "It asks for my card number.",
    email: "",
    name: "",
    message: "",
  });
  assert.equal(reported.status, 200, JSON.stringify(reported.body));
  const early = ["request_created", "upload_completed", "upload_started"];
  const totals = async (
    table: "usage" | "usage_daily",
  ): Promise<Record<string, [number, number]>> =>
    Object.fromEntries(
      (
        await rows(
          server.db,
          sql(
            `SELECT type, sum(count) AS count, sum(bytes) AS bytes FROM
               (SELECT type, ${table === "usage" ? "1" : "count"} AS count, bytes FROM ${table})
             WHERE type IN ('request_created', 'upload_started', 'upload_completed')
             GROUP BY type`,
          ),
        )
      ).map((row): [string, [number, number]] => [
        String(row["type"]),
        [Number(row["count"]), Number(row["bytes"])],
      ]),
    );
  const before = await totals("usage");
  assert.deepEqual(Object.keys(before).sort(), early.sort());

  // The request ends 20 minutes in (its link, then its file); its rows go 30 days after that.
  server.advance(20 * MINUTE + 29 * DAY);
  await sweep(server.deps, 50);
  assert.equal(
    (await rows(server.db, sql(`SELECT id FROM requests WHERE id = ?`, id)))
      .length,
    1,
  );
  server.advance(DAY + 2 * DAY);
  await sweep(server.deps, 50);
  assert.deepEqual(
    await rows(server.db, sql(`SELECT id FROM requests WHERE id = ?`, id)),
    [],
  );
  assert.deepEqual(await files(server, id), []);
  // A report outlives the request's rows.
  assert.equal(
    (
      await rows(
        server.db,
        sql(`SELECT id FROM reports WHERE request_id = ?`, id),
      )
    ).length,
    1,
  );
  // The early records moved to the daily totals, unchanged.
  assert.deepEqual(await totals("usage"), {});
  assert.deepEqual(await totals("usage_daily"), before);

  server.advance(defaultPlan.keepReportsDays * DAY);
  await sweep(server.deps, 50);
  assert.deepEqual(
    await rows(
      server.db,
      sql(`SELECT id FROM reports WHERE request_id = ?`, id),
    ),
    [],
  );
  assert.deepEqual(await totals("usage_daily"), before);
  assert.deepEqual(server.errors, []);
});

test("a file the bucket refuses is left for the next run, and the others still go", async () => {
  const server = newServer();
  const requester = await newRequester();
  const id = await createRequest(server, requester, { expiresIn: 600 });
  const refused = await sendFile(server, id, requester, randomBytes(100));
  await sendFile(server, id, requester, randomBytes(200));
  server.advance(10 * MINUTE + 1);
  const failing = {
    ...server.deps,
    storage: {
      ...server.storage,
      remove: (key: string) =>
        key.endsWith(refused.fileId)
          ? Promise.reject(new StorageError("remove: status 500"))
          : server.storage.remove(key),
    },
  };
  assert.deepEqual(await sweep(failing, 50), { removed: 1, failed: 1 });
  assert.deepEqual(await server.storage.list(`files/${id}/`), [
    `files/${id}/${refused.fileId}`,
  ]);
  assert.equal(server.errors.length, 1);
  assert.deepEqual(await sweep(server.deps, 50), { removed: 1, failed: 0 });
  assert.deepEqual(await server.storage.list(`files/${id}/`), []);
});

test(
  "each statement the sweep runs reads through an index, never a whole table",
  {
    skip:
      backend === "d1" ? "EXPLAIN QUERY PLAN is read on node:sqlite" : false,
  },
  async () => {
    const server = newServer();
    const statements: Statement[] = [
      ...markStatements(Date.now(), defaultPlan),
      notGone(15),
      notGone(10, "AND request_id = ?", "x"),
      sql(
        `UPDATE files SET gone_at = ? WHERE id IN (SELECT value FROM json_each(?))`,
        1,
        "[]",
      ),
      toMove,
      waiting(1),
      toTell(Date.now(), 1),
      forgetStatement(Date.now()),
      ...purgeStatements(Date.now(), defaultPlan),
    ];
    for (const statement of statements) {
      const plan = (
        await rows(
          server.db,
          sql(`EXPLAIN QUERY PLAN ${statement.text}`, ...statement.params),
        )
      ).map((row) => String(row["detail"]));
      const what = `${statement.text.replace(/\s+/g, " ").slice(0, 70)}…\n${plan.join("\n")}`;
      assert.ok(
        plan.some((line) => /^(SEARCH|SCAN) /.test(line)),
        what,
      );
      // A scan reads every row of what it scans: allowed only through the partial indexes, which
      // hold just the rows the sweep is there to visit.
      for (const line of plan)
        if (/^SCAN (files|requests|reports|usage|alerts|f|r)\b/.test(line))
          assert.match(
            line,
            /^SCAN files USING (COVERING )?INDEX (files_uploading|files_to_remove)$|^SCAN requests USING (COVERING )?INDEX requests_held$/,
            what,
          );
    }
  },
);
