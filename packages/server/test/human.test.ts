// The bot check (human.ts; DECISIONS D43, D54): what siteverify's replies mean, Cloudflare's own
// siteverify with its test keys, and which calls the API checks, on node:sqlite and on D1.
//
// Seen failing on 2026-12-18, each break applied and then undone:
// - "names the check page's hostname" (and "Cloudflare's siteverify"): with the reply's hostname not
//   compared.
// - "sent only the secret": with the visitor's address added as remoteip.
// - "not the visitor's fault": with every refusal read as the token's.
// - "Cloudflare's siteverify": with the token sent as "token" instead of "response".
// - "needs a token": with createRequest not checking; and with reportRequest not checking.
// - "one check covers": with every file checked (the second file was refused); and with no file checked.
// - "refuses a token": with a token accepted on an instance without the check.
// - "says so to the operator": with onError not called.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  HUMAN_TOKEN_MAX,
  HumanCheckUnavailable,
  SITEVERIFY,
  humanCheck,
  turnstile,
  type HumanCheck,
} from "../src/human.ts";
import { rows, sql } from "../src/sql.ts";
import {
  createRequest,
  delivery,
  newRequester,
  newServer,
  type Server,
} from "./helpers.ts";

const HOST = "check.example";

/** A fetch that answers siteverify with `reply`, and records what it was sent. */
function siteverify(reply: unknown, status = 200) {
  const sent: { url: string; body: unknown }[] = [];
  const fetcher: typeof fetch = (input, init) => {
    sent.push({
      url: input instanceof Request ? input.url : input.toString(),
      body: JSON.parse(
        typeof init?.body === "string" ? init.body : "null",
      ) as unknown,
    });
    return Promise.resolve(
      new Response(JSON.stringify(reply), {
        status,
        headers: { "content-type": "application/json" },
      }),
    );
  };
  return { fetcher, sent };
}

test("a token passes only when Cloudflare says so and names the check page's hostname", async () => {
  const pass = siteverify({ success: true, hostname: HOST });
  assert.equal(await turnstile("secret", HOST, pass.fetcher)("t"), true);
  const elsewhere = siteverify({ success: true, hostname: "other.example" });
  assert.equal(await turnstile("secret", HOST, elsewhere.fetcher)("t"), false);
  for (const code of ["timeout-or-duplicate", "invalid-input-response"]) {
    const refused = siteverify({ success: false, "error-codes": [code] });
    assert.equal(
      await turnstile("secret", HOST, refused.fetcher)("t"),
      false,
      code,
    );
  }
});

test("siteverify is sent only the secret and the token, and never an empty or overlong token", async () => {
  const pass = siteverify({ success: true, hostname: HOST });
  const check = turnstile("the secret", HOST, pass.fetcher);
  assert.equal(await check("a token"), true);
  assert.deepEqual(pass.sent, [
    { url: SITEVERIFY, body: { secret: "the secret", response: "a token" } },
  ]);
  assert.equal(await check(""), false);
  assert.equal(await check("x".repeat(HUMAN_TOKEN_MAX + 1)), false);
  assert.equal(pass.sent.length, 1, "neither was sent");
  assert.equal(await check("x".repeat(HUMAN_TOKEN_MAX)), true);
  assert.equal(pass.sent.length, 2, "the longest token was sent");
});

test("a refused secret, Cloudflare's error or no answer is not the visitor's fault", async () => {
  for (const code of [
    "missing-input-secret",
    "invalid-input-secret",
    "bad-request",
    "internal-error",
  ]) {
    const ours = siteverify({ success: false, "error-codes": [code] });
    await assert.rejects(
      turnstile("secret", HOST, ours.fetcher)("t"),
      HumanCheckUnavailable,
      code,
    );
  }
  const down = siteverify({}, 500);
  await assert.rejects(
    turnstile("secret", HOST, down.fetcher)("t"),
    HumanCheckUnavailable,
  );
  const unreachable: typeof fetch = () =>
    Promise.reject(new TypeError("fetch failed"));
  await assert.rejects(
    turnstile("secret", HOST, unreachable)("t"),
    HumanCheckUnavailable,
  );
  const notJson: typeof fetch = () => Promise.resolve(new Response("<html>"));
  await assert.rejects(
    turnstile("secret", HOST, notJson)("t"),
    HumanCheckUnavailable,
  );
});

test("an instance's settings give no check, Turnstile, or with only one of the two, a check that is unavailable", async () => {
  assert.equal(humanCheck(undefined, undefined), undefined);
  assert.equal(humanCheck("", ""), undefined);
  assert.equal(typeof humanCheck("secret", HOST), "function");
  for (const [secret, host] of [
    ["secret", undefined],
    [undefined, HOST],
    ["", HOST],
  ] as const) {
    const half = humanCheck(secret, host);
    assert.ok(half, `${String(secret)} ${String(host)}`);
    await assert.rejects(half("t"), HumanCheckUnavailable);
  }
});

// Cloudflare's test keys (developers.cloudflare.com/turnstile/troubleshooting/testing): the dummy token
// that the test sitekeys make, and secrets that always pass, always fail, and say the token was spent.
// A passing reply names example.com.
const DUMMY = "XXXX.DUMMY.TOKEN.XXXX";
const PASSES = "1x0000000000000000000000000000000AA";
const FAILS = "2x0000000000000000000000000000000AA";
const SPENT = "3x0000000000000000000000000000000AA";

test("Cloudflare's siteverify, with its test keys, as the server calls it", async () => {
  assert.equal(await turnstile(PASSES, "example.com")(DUMMY), true);
  assert.equal(await turnstile(PASSES, HOST)(DUMMY), false, "other hostname");
  assert.equal(await turnstile(FAILS, "example.com")(DUMMY), false);
  assert.equal(await turnstile(SPENT, "example.com")(DUMMY), false);
});

/** A server with a check that passes the tokens in `good`, and records every token it is asked about. */
function checked(good = new Set(["good"])) {
  const asked: string[] = [];
  const human: HumanCheck = (token) => {
    asked.push(token);
    return Promise.resolve(good.has(token));
  };
  return { server: newServer(undefined, {}, { human }), asked };
}

const count = async (server: Server, table: "requests" | "files" | "reports") =>
  Number(
    (await rows(server.db, sql(`SELECT count(*) AS n FROM ${table}`)))[0]?.[
      "n"
    ] ?? -1,
  );

const reportBody = (more: Record<string, unknown> = {}) => ({
  reason: "phishing",
  details: "It asks for my bank password.",
  email: "",
  name: "",
  message: "",
  ...more,
});

test("an instance with the check needs a token to ask for files and to report, and keeps nothing without one", async () => {
  const { server, asked } = checked();
  const requester = await newRequester();
  for (const check of [undefined, "bad", "x".repeat(HUMAN_TOKEN_MAX + 1)]) {
    const reply = await server.call(
      "POST",
      "/api/requests",
      requester.createBody(check === undefined ? {} : { check }),
    );
    assert.equal(reply.status, 403, String(check));
    assert.deepEqual(reply.body, { error: "human-check-failed" });
  }
  assert.deepEqual(
    asked,
    ["bad"],
    "only a token of a possible length is asked about",
  );
  assert.equal(await count(server, "requests"), 0);
  const id = await createRequest(server, requester, { check: "good" });
  assert.equal(await count(server, "requests"), 1, "positive control");

  for (const check of [undefined, "bad"]) {
    const reply = await server.call(
      "POST",
      `/api/requests/${id}/report`,
      reportBody(check === undefined ? {} : { check }),
    );
    assert.equal(reply.status, 403, String(check));
  }
  assert.equal(await count(server, "reports"), 0);
  const reported = await server.call(
    "POST",
    `/api/requests/${id}/report`,
    reportBody({ check: "good" }),
  );
  assert.equal(reported.status, 200, JSON.stringify(reported.body));
  assert.equal(await count(server, "reports"), 1, "positive control");
  for (const check of ["", 7, null])
    assert.equal(
      (
        await server.call(
          "POST",
          "/api/requests",
          requester.createBody({ check }),
        )
      ).status,
      400,
      JSON.stringify(check),
    );
});

test("one check covers the files sent together: the first of a delivery to a request needs it", async () => {
  const { server, asked } = checked();
  const requester = await newRequester();
  const id = await createRequest(server, requester, { check: "good" });
  const other = await createRequest(server, await newRequester(), {
    check: "good",
  });
  asked.length = 0;
  const start = (requestId: string, body: Record<string, unknown>) =>
    server.call("POST", `/api/requests/${requestId}/files`, {
      size: 1,
      ...body,
    });
  const together = delivery();
  assert.equal((await start(id, { deliveryId: together })).status, 403);
  assert.equal(
    (await start(id, { deliveryId: together, check: "bad" })).status,
    403,
  );
  assert.equal(await count(server, "files"), 0);
  const first = await start(id, { deliveryId: together, check: "good" });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const second = await start(id, { deliveryId: together });
  assert.equal(second.status, 201, JSON.stringify(second.body));
  assert.equal(await count(server, "files"), 2);
  assert.deepEqual(asked, ["bad", "good"], "the second file was not checked");
  // The same delivery id at another request is a new delivery there.
  assert.equal((await start(other, { deliveryId: together })).status, 403);
  assert.equal(
    (await start(other, { deliveryId: together, check: "good" })).status,
    201,
  );
});

test("an instance without the check refuses a token, so a page and a server set up differently fail at once", async () => {
  const server = newServer();
  const requester = await newRequester();
  assert.equal(
    (
      await server.call(
        "POST",
        "/api/requests",
        requester.createBody({ check: "good" }),
      )
    ).status,
    400,
  );
  const id = await createRequest(server, requester);
  const together = delivery();
  for (const [path, body] of [
    [
      `/api/requests/${id}/files`,
      { size: 1, deliveryId: together, check: "good" },
    ],
    [`/api/requests/${id}/report`, reportBody({ check: "good" })],
  ] as const)
    assert.equal((await server.call("POST", path, body)).status, 400, path);
  // Without a token, as before (positive control).
  assert.equal(
    (
      await server.call("POST", `/api/requests/${id}/files`, {
        size: 1,
        deliveryId: together,
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await server.call("POST", `/api/requests/${id}/files`, {
        size: 1,
        deliveryId: together,
        check: "good",
      })
    ).status,
    400,
    "nor on a later file of a delivery",
  );
});

test("a check that cannot be asked refuses as unavailable, and says so to the operator", async () => {
  const human: HumanCheck = () =>
    Promise.reject(new HumanCheckUnavailable("invalid-input-secret"));
  const server = newServer(undefined, {}, { human });
  const reply = await server.call(
    "POST",
    "/api/requests",
    (await newRequester()).createBody({ check: "good" }),
  );
  assert.equal(reply.status, 503);
  assert.deepEqual(reply.body, { error: "human-check-unavailable" });
  assert.equal(server.errors.length, 1);
  assert.match(String(server.errors[0]), /invalid-input-secret/);
});
