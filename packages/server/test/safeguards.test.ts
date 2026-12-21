// The service-wide safeguards (safeguards.ts) against a scripted client, on node:sqlite and on D1: each
// alerts at 80% and refuses past 100%, once a day each (PHASES.md, Phase 4; DECISIONS D47).
//
// Seen failing on 2026-12-18:
// - "requests a day": with an alert sent each time, not once a day; and with the trigger that keeps
//   the daily totals adding nothing (no alert, nothing refused).
// - "bytes stored": with uploads not checked; and with the trigger that gives room back as files go
//   doing nothing.
// - "downloads a day": with downloads refused past the limit.
// - "could not be sent": with an alert that failed left recorded as sent.
// - "one given up takes nothing" (2026-12-21): with the day's bytes counted as files are announced, as
//   before (the fifth start was refused); with uploads under way left out (the last start was accepted);
//   and with the trigger that takes an ended upload off the gauge doing nothing.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bodySize } from "@almondtransfer-lite/crypto";
import { defaultPlan, type Plan } from "../src/plan.ts";
import { rows, sql } from "../src/sql.ts";
import { sweep } from "../src/sweep.ts";
import {
  createRequest,
  delivery,
  newRequester,
  newServer,
  randomBytes,
  sendFile,
  type Server,
} from "./helpers.ts";

const DAY = 24 * 60 * 60 * 1000;

function guarded(safeguards: Partial<Plan["safeguards"]>) {
  const sent: { subject: string; text: string }[] = [];
  let failNext = false;
  const plan: Plan = {
    ...defaultPlan,
    safeguards: { ...defaultPlan.safeguards, ...safeguards },
  };
  const server = newServer(
    plan,
    {},
    {
      alert: (subject, text) => {
        if (failNext) {
          failNext = false;
          return Promise.reject(new Error("not sent"));
        }
        sent.push({ subject, text });
        return Promise.resolve();
      },
    },
  );
  return {
    server,
    subjects: () => sent.map((alert) => alert.subject),
    texts: () => sent.map((alert) => alert.text),
    failNextAlert: () => {
      failNext = true;
    },
  };
}

const startFile = (server: Server, id: string, size: number) =>
  server.call("POST", `/api/requests/${id}/files`, {
    size,
    deliveryId: delivery(),
  });

async function gaugeOf(
  server: Server,
  name: "stored_bytes" | "uploading_bytes",
) {
  const [gauge, live] = await server.db.batch([
    sql(`SELECT value FROM gauges WHERE name = ?`, name),
    sql(
      `SELECT coalesce(sum(body_size), 0) AS bytes FROM files
       WHERE state = 'uploading' OR (state = 'complete' AND ? = 'stored_bytes')`,
      name,
    ),
  ]);
  return {
    gauge: Number(gauge?.[0]?.["value"]),
    live: Number(live?.[0]?.["bytes"]),
  };
}

test("requests a day: an alert at 80%, refused past 100%, each alert once; a new day starts again", async () => {
  const { server, subjects, texts } = guarded({ requestsPerDay: 5 });
  const requester = await newRequester();
  const ids: string[] = [];
  for (let i = 0; i < 3; i++) ids.push(await createRequest(server, requester));
  assert.deepEqual(subjects(), []);
  ids.push(await createRequest(server, requester));
  assert.deepEqual(subjects(), [
    "Safety alert on almondtransfer.test: Requests today at 80%",
  ]);
  ids.push(await createRequest(server, requester)); // exactly the limit
  for (let i = 0; i < 2; i++) {
    const refused = await server.call(
      "POST",
      "/api/requests",
      requester.createBody(),
    );
    assert.equal(refused.status, 503);
    assert.equal(refused.body.error, "busy");
  }
  assert.deepEqual(subjects(), [
    "Safety alert on almondtransfer.test: Requests today at 80%",
    "Safety alert on almondtransfer.test: Requests today at 100%",
  ]);
  // An alert names no request, and says what still works.
  for (const text of texts())
    for (const id of ids) assert.ok(!text.includes(id));
  assert.match(texts()[1] ?? "", /New requests and uploads are refused/);
  // The requester's own actions still work.
  const owner = { ownerToken: requester.ownerToken64 };
  assert.equal(
    (await server.call("POST", `/api/requests/${ids[0] ?? ""}/list`, owner))
      .status,
    200,
  );
  assert.equal(
    (await server.call("POST", `/api/requests/${ids[0] ?? ""}/delete`, owner))
      .status,
    200,
  );
  server.advance(DAY);
  await createRequest(server, requester);
  assert.equal(subjects().length, 2);
  assert.deepEqual(server.errors, []);
});

test("bytes stored: refused past the limit, with room again as files go; the gauge stays exact", async () => {
  const unit = bodySize(1000);
  const { server, subjects } = guarded({ storedBytes: 3 * unit });
  const requester = await newRequester();
  const id = await createRequest(server, requester);
  const first = await sendFile(server, id, requester, randomBytes(1000));
  await sendFile(server, id, requester, randomBytes(1000));
  assert.deepEqual(subjects(), []);
  await sendFile(server, id, requester, randomBytes(1000)); // exactly the limit
  assert.deepEqual(subjects(), [
    "Safety alert on almondtransfer.test: Bytes stored at 80%",
  ]);
  const refused = await startFile(server, id, 1000);
  assert.equal(refused.status, 503);
  assert.equal(refused.body.error, "busy");
  assert.equal(
    subjects().at(-1),
    "Safety alert on almondtransfer.test: Bytes stored at 100%",
  );

  // Removing a file makes room; an upload holds its room until it is aborted.
  const removed = await server.call("POST", `/api/requests/${id}/remove`, {
    ownerToken: requester.ownerToken64,
    fileIds: [first.fileId],
  });
  assert.equal(removed.status, 200);
  const started = await startFile(server, id, 1000);
  assert.equal(started.status, 201);
  assert.equal((await startFile(server, id, 1000)).status, 503);
  assert.equal(
    (
      await server.call(
        "POST",
        `/api/files/${started.body.fileId as string}/abort`,
        { uploadToken: started.body.uploadToken },
      )
    ).status,
    200,
  );
  assert.deepEqual(await gaugeOf(server, "stored_bytes"), {
    gauge: 2 * unit,
    live: 2 * unit,
  });
  // Expiry, through the sweep, gives the room back too.
  server.advance(4 * DAY);
  await sweep(server.deps, 50);
  assert.deepEqual(await gaugeOf(server, "stored_bytes"), {
    gauge: 0,
    live: 0,
  });
  assert.deepEqual(server.errors, []);
});

test("new bytes a day: deleting makes no room today; the next day does", async () => {
  const unit = bodySize(1000);
  const { server, subjects } = guarded({ newBytesPerDay: 2 * unit });
  const requester = await newRequester();
  const id = await createRequest(server, requester);
  const first = await sendFile(server, id, requester, randomBytes(1000));
  await sendFile(server, id, requester, randomBytes(1000));
  assert.deepEqual(subjects(), [
    "Safety alert on almondtransfer.test: New bytes today at 80%",
  ]);
  assert.equal((await startFile(server, id, 1000)).status, 503);
  await server.call("POST", `/api/requests/${id}/remove`, {
    ownerToken: requester.ownerToken64,
    fileIds: [first.fileId],
  });
  assert.equal((await startFile(server, id, 1000)).status, 503);
  server.advance(DAY);
  assert.equal((await startFile(server, id, 1000)).status, 201);
  assert.deepEqual(server.errors, []);
});

test("new bytes a day: an upload counts while it is under way, and one given up takes nothing (D68)", async () => {
  const unit = bodySize(1000);
  const { server, subjects } = guarded({ newBytesPerDay: 4 * unit });
  const requester = await newRequester();
  const id = await createRequest(server, requester);
  // More than a day's worth of files announced and given up: not one byte sent.
  for (let i = 0; i < 6; i++) {
    const started = await startFile(server, id, 1000);
    assert.equal(started.status, 201, `start ${String(i)}`);
    assert.deepEqual(await gaugeOf(server, "uploading_bytes"), {
      gauge: unit,
      live: unit,
    });
    const given = await server.call(
      "POST",
      `/api/files/${started.body.fileId as string}/abort`,
      { uploadToken: started.body.uploadToken },
    );
    assert.equal(given.status, 200);
  }
  assert.deepEqual(subjects(), []);
  assert.deepEqual(await gaugeOf(server, "uploading_bytes"), {
    gauge: 0,
    live: 0,
  });
  // One that arrives counts once, and two under way count too: no room is left for another.
  await sendFile(server, id, requester, randomBytes(1000));
  assert.equal((await startFile(server, id, 1000)).status, 201);
  assert.equal((await startFile(server, id, 1000)).status, 201);
  assert.equal((await startFile(server, id, 1000)).status, 201);
  assert.equal((await startFile(server, id, 1000)).status, 503);
  assert.deepEqual(server.errors, []);
});

test("downloads a day: alerted on, never refused", async () => {
  const { server, subjects, texts } = guarded({ downloadsPerDay: 1 });
  const requester = await newRequester();
  const id = await createRequest(server, requester);
  const sent = await sendFile(server, id, requester, randomBytes(100));
  for (let i = 0; i < 3; i++) {
    const download = await server.call(
      "POST",
      `/api/files/${sent.fileId}/download`,
      { ownerToken: requester.ownerToken64 },
    );
    assert.equal(download.status, 200);
  }
  assert.deepEqual(subjects(), [
    "Safety alert on almondtransfer.test: Downloads today at 80%",
    "Safety alert on almondtransfer.test: Downloads today at 100%",
  ]);
  assert.match(texts()[1] ?? "", /Downloads still work/);
  assert.doesNotMatch(texts()[1] ?? "", /refused/);
});

test("an alert that could not be sent is tried again by the next action", async () => {
  const { server, subjects, failNextAlert } = guarded({ requestsPerDay: 5 });
  const requester = await newRequester();
  for (let i = 0; i < 3; i++) await createRequest(server, requester);
  failNextAlert();
  await createRequest(server, requester);
  assert.deepEqual(subjects(), []);
  assert.equal(server.errors.length, 1);
  await createRequest(server, requester);
  assert.deepEqual(subjects(), [
    "Safety alert on almondtransfer.test: Requests today at 80%",
  ]);
  const [recorded] = await rows(
    server.db,
    sql(`SELECT count(*) AS n FROM alerts WHERE name = 'requestsPerDay'`),
  );
  assert.equal(Number(recorded?.["n"]), 1);
});
