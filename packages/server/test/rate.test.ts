// The per-visitor limits (rate.ts; DECISIONS D48) against a scripted client, on node:sqlite and on D1:
// bursts a minute by kind, the daily cap on new requests, and that no address is kept.
//
// Seen failing on 2026-12-18:
// - "as many times a day": with the cap raised by 1000 in rate.ts; and with createRequest not counting.
// - "keeps no address": with the address stored as the key; with the sweep keeping old counts; and with
//   it keeping old salts.
// - "bursts": with the per-kind check off; and with the "api" check off.
// - "reports have": with reports not counted under their own kind.
// - "own plan": with zero accepted; and with keys other than the limits accepted.
//   On 2026-12-22 (D73): with holdReported not checked; and with a takedown allowed without the lock.
// - "wrangler.jsonc": with RATE_ASK's limit at 11.
// - "whole /64" (2026-12-21): with each address counted by itself, as before.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";
import { defaultPlan, planWith, type Plan } from "../src/plan.ts";
import { memoryLimiter, oneVisitor } from "../src/rate.ts";
import { rows, sql } from "../src/sql.ts";
import { sweep } from "../src/sweep.ts";
import { createRequest, newRequester, newServer } from "./helpers.ts";

const DAY = 24 * 60 * 60 * 1000;
const A = "203.0.113.7";
const B = "2001:db8::42";

const lifted: Plan["rates"] = { api: 1e6, ask: 1e6, file: 1e6, report: 1e6 };

function limited(change: Partial<Plan>) {
  const plan: Plan = { ...defaultPlan, rates: lifted, ...change };
  let server: ReturnType<typeof newServer> | undefined = undefined;
  const limiter = memoryLimiter(plan.rates, () => server?.deps.now() ?? 0);
  server = newServer(plan, {}, { limiter });
  return server;
}

const ask = async (server: ReturnType<typeof newServer>) =>
  server.call("POST", "/api/requests", (await newRequester()).createBody());

async function requestCount(server: ReturnType<typeof newServer>) {
  const [row] = await rows(
    server.db,
    sql(`SELECT count(*) AS n FROM requests`),
  );
  return Number(row?.["n"]);
}

test("a visitor may ask for files as many times a day as the plan allows; others and the next day may too", async () => {
  const server = limited({ requestsPerVisitorPerDay: 3 });
  server.from(A);
  for (let i = 0; i < 3; i++) assert.equal((await ask(server)).status, 201);
  assert.equal(await requestCount(server), 3);
  const refused = await ask(server);
  assert.equal(refused.status, 429);
  assert.equal(refused.body.error, "too-many-today");
  assert.equal(
    await requestCount(server),
    3,
    "a refused call makes no request",
  );

  server.from(B);
  assert.equal((await ask(server)).status, 201);

  server.from(A);
  server.advance(DAY);
  assert.equal((await ask(server)).status, 201);
});

test("an IPv6 visitor is their whole /64: another address in it is no new visitor (D69)", async () => {
  const server = limited({
    requestsPerVisitorPerDay: 2,
    rates: { ...lifted, report: 1 },
  });
  const report = () => server.call("POST", "/api/requests/x/report", {});
  server.from("2001:db8:1:2::1");
  assert.equal((await ask(server)).status, 201);
  assert.notEqual((await report()).status, 429);
  server.from("2001:db8:1:2:ffff:eeee:dddd:cccc");
  assert.equal((await ask(server)).status, 201);
  assert.equal((await ask(server)).body.error, "too-many-today");
  server.from("2001:db8:1:3::1");
  assert.equal((await ask(server)).status, 201, "the next /64 is another");
});

test("what an address counts as", () => {
  for (const [address, visitor] of [
    ["192.0.2.1", "192.0.2.1"],
    ["192.0.2.1:50123", "192.0.2.1"],
    ["::ffff:192.0.2.1", "192.0.2.1"],
    ["::ffff:c000:201", "192.0.2.1"],
    ["2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"],
    ["2001:DB8:1:2::", "2001:db8:1:2::/64"],
    ["2001:db8::42", "2001:db8:0:0::/64"],
    ["2001:0db8:0000:0000:ffff::1", "2001:db8:0:0::/64"],
    ["[2001:db8::42]:443", "2001:db8:0:0::/64"],
    ["fe80::1%en0", "fe80:0:0:0::/64"],
    ["::1", "0:0:0:0::/64"],
    ["unknown", "unknown"],
    ["not:an:address", "not:an:address"],
  ] as const)
    assert.equal(oneVisitor(address), visitor, address);
});

test("the database keeps no address: an HMAC under a salt made each day, both gone once the day is over", async () => {
  const server = limited({});
  server.from(A);
  await ask(server);
  await ask(server);

  const [visitor] = await rows(
    server.db,
    sql(`SELECT day, key, requests FROM visitors`),
  );
  const [salt] = await rows(server.db, sql(`SELECT day, salt FROM salts`));
  assert.equal(visitor?.["requests"], 2);
  assert.ok(salt?.["salt"] instanceof Uint8Array && salt["salt"].length === 32);
  // An independent HMAC-SHA-256 of the address under the stored salt finds the same key.
  const expected = createHmac("sha256", salt["salt"])
    .update(A)
    .digest("base64url");
  assert.equal(visitor["key"], expected);

  // Nothing in any table holds the address; the same search finds the key, so it reads every row.
  const tables = await rows(
    server.db,
    sql(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%'`,
    ),
  );
  assert.ok(tables.some((table) => table["name"] === "visitors"));
  let dump = "";
  for (const table of tables)
    dump += JSON.stringify(
      await rows(server.db, sql(`SELECT * FROM "${String(table["name"])}"`)),
      (_, value: unknown) =>
        value instanceof Uint8Array
          ? Buffer.from(value).toString("latin1")
          : value,
    );
  assert.ok(dump.includes(expected));
  assert.ok(!dump.includes(A));

  // The next day has its own salt, so the same address has another key.
  server.advance(DAY);
  await ask(server);
  const keys = await rows(
    server.db,
    sql(`SELECT day, key FROM visitors ORDER BY day`),
  );
  assert.equal(keys.length, 2);
  assert.notEqual(keys[0]?.["key"], keys[1]?.["key"]);

  // The sweep deletes the day that is over, salt and counts, and keeps today's.
  await sweep(server.deps, 15);
  const left = await server.db.batch([
    sql(`SELECT day FROM visitors`),
    sql(`SELECT day FROM salts`),
  ]);
  const today = new Date(server.deps.now()).toISOString().slice(0, 10);
  assert.deepEqual(
    left.map((found) => found.map((row) => row["day"])),
    [[today], [today]],
  );
});

test("bursts: more calls a minute than the plan allows are refused, by kind and by visitor, until the next minute", async () => {
  const server = limited({ rates: { api: 8, ask: 2, file: 1e6, report: 1 } });
  server.from(A);
  const requester = await newRequester();
  for (let i = 0; i < 2; i++)
    assert.equal(
      (await server.call("POST", "/api/requests", requester.createBody()))
        .status,
      201,
    );
  const third = await ask(server);
  assert.equal(third.status, 429);
  assert.equal(third.body.error, "too-many-tries");

  server.from(B);
  assert.equal((await ask(server)).status, 201, "another visitor may");

  // Every call counts toward "api", even one to no route: A has made 3, so 5 more are allowed.
  server.from(A);
  const statuses: number[] = [];
  for (let i = 0; i < 6; i++)
    statuses.push((await server.call("GET", "/api/nothing-here")).status);
  assert.deepEqual(statuses, [404, 404, 404, 404, 404, 429]);

  server.advance(60_000);
  assert.equal((await ask(server)).status, 201, "the next minute starts again");
});

test("reports have their own limit a minute", async () => {
  const server = limited({ rates: { ...lifted, report: 1 } });
  server.from(A);
  const requestId = await createRequest(server, await newRequester());
  const report = {
    reason: "phishing",
    details: "It asks for my card number.",
    email: "",
    name: "Your bank",
    message: "Send us your card number.",
  };
  const first = await server.call(
    "POST",
    `/api/requests/${requestId}/report`,
    report,
  );
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const second = await server.call(
    "POST",
    `/api/requests/${requestId}/report`,
    report,
  );
  assert.equal(second.status, 429);
  assert.equal(second.body.error, "too-many-tries");
});

test("an instance's own plan sets only per-visitor limits, safeguards and what a report does, and no number below one", () => {
  assert.equal(planWith(undefined), defaultPlan);
  assert.equal(planWith(""), defaultPlan);
  const own = planWith(
    JSON.stringify({
      requestsPerVisitorPerDay: 500,
      sharesPerVisitorPerDay: 50,
      share: false,
      rates: { ask: 60 },
      safeguards: { storedBytes: 10 },
      takedownAfterSeconds: 5400,
      holdReported: true,
    }),
  );
  assert.deepEqual([own.takedownAfterSeconds, own.holdReported], [5400, true]);
  assert.equal(planWith('{"holdReported":true}').takedownAfterSeconds, 0);
  assert.equal(own.requestsPerVisitorPerDay, 500);
  assert.deepEqual(own.rates, { ...defaultPlan.rates, ask: 60 });
  assert.deepEqual(own.safeguards, {
    ...defaultPlan.safeguards,
    storedBytes: 10,
  });
  assert.equal(own.sharesPerVisitorPerDay, 50);
  for (const key of [
    "emailsPerDay",
    "confirmsPerVisitorPerDay",
    "confirmsPerAddressPerDay",
  ] as const)
    assert.equal(planWith(JSON.stringify({ [key]: 7 }))[key], 7);
  assert.deepEqual(own.share, { ...defaultPlan.share, on: false });
  assert.equal(defaultPlan.share.on, true, "the default plan is not changed");
  assert.equal(own.maxFiles, defaultPlan.maxFiles);
  assert.equal(defaultPlan.rates.ask, 10, "the default plan is not changed");
  for (const bad of [
    { maxFiles: [500] },
    { rates: { download: 5 } },
    { rates: { ask: 0 } },
    { rates: { ask: 1.5 } },
    { rates: { ask: "60" } },
    { requestsPerVisitorPerDay: -1 },
    { sharesPerVisitorPerDay: 0 },
    { emailsPerDay: 0 },
    { share: 0 },
    { holdReported: 1 },
    { holdReported: true, takedownAfterSeconds: 0 },
    { takedownAfterSeconds: 5400 }, // it would delete what the police may need
    { share: { maxFiles: 500 } },
    { safeguards: [] },
    [],
    null,
  ])
    assert.throws(
      () => planWith(JSON.stringify(bad)),
      /^Error: PLAN/,
      JSON.stringify(bad),
    );
  assert.throws(() => planWith("{"), SyntaxError);
});

test("Cloudflare's rate limits in wrangler.jsonc are the plan's, a minute each", () => {
  const parsed = ts.parseConfigFileTextToJson(
    "wrangler.jsonc",
    readFileSync("wrangler.jsonc", "utf8"),
  );
  const config = parsed.config as {
    ratelimits: {
      name: string;
      namespace_id: string;
      simple: { limit: number; period: number };
    }[];
  };
  assert.deepEqual(
    Object.fromEntries(
      config.ratelimits.map((binding) => [binding.name, binding.simple]),
    ),
    Object.fromEntries(
      Object.entries(defaultPlan.rates).map(([kind, limit]) => [
        `RATE_${kind.toUpperCase()}`,
        { limit, period: 60 },
      ]),
    ),
  );
  assert.equal(
    new Set(config.ratelimits.map((binding) => binding.namespace_id)).size,
    4,
  );
});
