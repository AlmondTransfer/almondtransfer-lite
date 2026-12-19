// Every limit of a deployed instance, by calling its API directly as a client that skips the pages would
// (THREAT-MODEL.md, C5; L7): a request's choices, its files and bytes, part URLs and the length the
// bucket takes for a part, downloads, a closed request, the body cap, and each per-visitor rate. Each
// refusal is paired with the same call within the limit succeeding. Run with pnpm test:deployed:limits
// after pnpm test:deployed: its rate tests use up this machine's calls for a minute. Expiry, which takes
// ten minutes, is expiry.spec.ts.
//
// Cloudflare's rate limiting counts approximately and in each location apart, and lets calls through past
// the limit while its counts update, by an amount it does not bound. So the rate tests ask for a refusal
// by twice the limit, after calls that reached the API. The exact counts are tested on Node and on D1
// (packages/server/test/rate.test.ts). Not tested here: the requests a visitor may make in a day, which
// would take hours at the rate allowed, and the service-wide safeguards, which would refuse everyone.
//
// Seen failing on 2026-12-19 against a local server (Node and Garage), each test against its own break:
// any number taken as a choice; the files' count unchecked before and in the insert; the bytes the same;
// the part range unchecked; the upload token unchecked; the part's length left out of its signature (the
// bucket then took a short part); downloads not counted; a closed request unchecked before and in the
// insert; no body cap; and each of the four rates switched off.
import { expect, test } from "@playwright/test";
import {
  ClientError,
  createRequest,
  newDeliveryId,
  openRequest,
  sendFile,
  type CreatedRequest,
  type RequestChoices,
} from "../../packages/client/src/index.ts";
import {
  bodySize,
  requesterKeys,
  toBase64url,
} from "../../packages/crypto/src/index.ts";
import { defaultPlan } from "../../packages/server/src/plan.ts";
import { api, call, type Reply } from "./api.ts";
import { checkToken } from "./page.ts";

const MiB = 2 ** 20;
const GiB = 2 ** 30;
const check = checkToken === undefined ? {} : { check: checkToken };
const base: RequestChoices = {
  name: "Limits test",
  message: "",
  expiresIn: 600,
  maxBytes: 10 * MiB,
  maxFiles: 10,
  downloadsPerFile: 1,
};

const ask = (choices: Partial<RequestChoices> = {}) =>
  createRequest(api, { ...base, ...choices }, checkToken);
const refusal = (made: Promise<unknown>) =>
  made.then(
    () => "accepted",
    (error: unknown) =>
      error instanceof ClientError ? error.code : String(error),
  );
const owner = (created: CreatedRequest) => ({
  ownerToken: toBase64url(requesterKeys(created.root).ownerToken),
});
const start = (requestId: string, size: number) =>
  call("POST", `/api/requests/${requestId}/files`, {
    size,
    deliveryId: newDeliveryId(),
    ...check,
  });
async function remove(created: CreatedRequest) {
  const reply = await call(
    "POST",
    `/api/requests/${created.requestId}/delete`,
    owner(created),
  );
  expect(reply.status).toBe(200);
}
const madeUp = () => toBase64url(crypto.getRandomValues(new Uint8Array(16)));

test("choices outside the lists are refused, and each listed choice is accepted", async () => {
  const refused: [keyof RequestChoices, number][] = [
    ["expiresIn", 599],
    ["expiresIn", 601],
    ["expiresIn", 7 * 86400],
    ["maxBytes", 10 * MiB - 1],
    ["maxBytes", 6 * GiB],
    ["maxFiles", 2],
    ["maxFiles", 51],
    ["maxFiles", 250],
    ["downloadsPerFile", 0],
    ["downloadsPerFile", 4],
    ["downloadsPerFile", 6],
  ];
  for (const [field, value] of refused)
    expect(
      await refusal(ask({ [field]: value })),
      `${field} = ${String(value)}`,
    ).toBe("bad-request");
  const plan = defaultPlan;
  for (let i = 0; i < plan.maxFiles.length; i++) {
    const pick = (list: readonly number[]) => list[i % list.length] ?? 0;
    const created = await ask({
      expiresIn: pick(plan.expiresIn),
      maxBytes: pick(plan.maxBytes),
      maxFiles: pick(plan.maxFiles),
      downloadsPerFile: pick(plan.downloadsPerFile),
    });
    expect(created.requestId).toMatch(/^[\w-]{22}$/);
    await remove(created);
  }
});

test("a request takes no more files than it allows, even two at once", async () => {
  const created = await ask({ maxFiles: 1 });
  const id = created.requestId;
  const both = await Promise.all([start(id, 10), start(id, 10)]);
  expect(both.map((reply) => reply.status).sort()).toEqual([201, 409]);
  const third = await start(id, 10);
  expect(third.status).toBe(409);
  expect(third.body["error"]).toBe("too-many-files");
  await remove(created);
});

test("a request takes no more bytes than it allows, even two at once", async () => {
  const created = await ask({ maxBytes: 10 * MiB });
  const id = created.requestId;
  const over = await start(id, 10 * MiB + 1);
  expect(over.status).toBe(409);
  expect(over.body["error"]).toBe("too-large");
  expect((await start(id, 6 * MiB)).status).toBe(201);
  expect((await start(id, 4 * MiB + 1)).status).toBe(409);
  expect((await start(id, 4 * MiB)).status).toBe(201); // exactly the limit
  expect((await start(id, 5 * GiB + 1)).status).toBe(400); // over every choice

  const other = await ask({ maxBytes: 10 * MiB });
  const both = await Promise.all([
    start(other.requestId, 6 * MiB),
    start(other.requestId, 6 * MiB),
  ]);
  expect(both.map((reply) => reply.status).sort()).toEqual([201, 409]);
  await remove(created);
  await remove(other);
});

test("part URLs only for the file's own parts and with its token, and the bucket takes a part only at its signed length", async () => {
  const created = await ask();
  const started = await start(created.requestId, 1000);
  expect(started.status).toBe(201);
  const { fileId, uploadToken, partCount } = started.body as {
    fileId: string;
    uploadToken: string;
    partCount: number;
  };
  expect(partCount).toBe(1);
  const parts = (first: number, count: number, token = uploadToken) =>
    call("POST", `/api/files/${fileId}/parts`, {
      uploadToken: token,
      first,
      count,
    });
  for (const [first, count] of [
    [0, 1],
    [2, 1],
    [1, 2],
    [1, 0],
    [1, 21],
    [1.5, 1],
  ] as const)
    expect(
      (await parts(first, count)).status,
      `first ${String(first)}, count ${String(count)}`,
    ).toBe(400);
  const stranger = toBase64url(new Uint8Array(32).fill(7));
  expect((await parts(1, 1, stranger)).status).toBe(403);
  const issued = await parts(1, 1);
  expect(issued.status).toBe(200); // positive control
  const [url] = issued.body["urls"] as string[];
  if (url === undefined) throw new Error("no part URL");

  const length = bodySize(1000);
  const short = await fetch(url, {
    method: "PUT",
    body: new Uint8Array(length - 1),
  });
  console.log(
    `a part one byte short: the bucket answered ${String(short.status)}`,
  );
  expect(short.status, await short.text()).toBeGreaterThanOrEqual(400);
  expect(short.status).toBeLessThan(500);
  const exact = await fetch(url, {
    method: "PUT",
    body: new Uint8Array(length),
  });
  expect(exact.status).toBe(200); // positive control
  expect(exact.headers.get("etag")).toBeTruthy();
  await remove(created);
});

test("a file is downloaded no more times than its request allows", async () => {
  const created = await ask({ downloadsPerFile: 1 });
  const opened = await openRequest(api, created.requestId, created.linkKey);
  const bytes = crypto.getRandomValues(new Uint8Array(1000));
  await sendFile(
    api,
    opened,
    {
      name: "limits.bin",
      type: "application/octet-stream",
      size: bytes.length,
      stream: () => new Blob([bytes]).stream(),
    },
    { deliveryId: newDeliveryId(), path: "", ...check },
  );
  const listed = await call(
    "POST",
    `/api/requests/${created.requestId}/list`,
    owner(created),
  );
  expect(listed.status).toBe(200);
  const [file] = listed.body["files"] as { fileId: string }[];
  if (file === undefined) throw new Error("no file listed");
  const download = () =>
    call("POST", `/api/files/${file.fileId}/download`, owner(created));

  const first = await download();
  expect(first.status).toBe(200);
  expect(first.body["downloadsLeft"]).toBe(0);
  const got = await fetch(first.body["url"] as string);
  expect(got.status).toBe(200);
  expect((await got.arrayBuffer()).byteLength).toBe(bodySize(1000));
  const second = await download();
  expect(second.status).toBe(409);
  expect(second.body["error"]).toBe("no-downloads-left");
  await remove(created);
});

test("a closed request takes no more files", async () => {
  const created = await ask();
  expect((await start(created.requestId, 10)).status).toBe(201); // positive control
  const closed = await call(
    "POST",
    `/api/requests/${created.requestId}/close`,
    owner(created),
  );
  expect(closed.status).toBe(200);
  const after = await start(created.requestId, 10);
  expect(after.status).toBe(409);
  expect(after.body["error"]).toBe("closed");
  await remove(created);
});

test("a body over 64 KiB is refused before it is read", async () => {
  const path = `/api/requests/${madeUp()}/list`;
  const big = await call(
    "POST",
    path,
    JSON.stringify({ ownerToken: "x".repeat(64 * 1024) }),
  );
  expect(big.status).toBe(413);
  expect(big.body["error"]).toBe("request-too-large");
  const small = await call("POST", path, { ownerToken: "x" });
  expect(small.status).toBe(404); // positive control: read, and the request looked for
});

/** Sends calls, `batch` at a time, until one is refused for too many tries, at most twice the limit.
 * If the first is refused, the minute is waited out once, so earlier calls do not count. */
async function untilRefused(
  limit: number,
  send: () => Promise<Reply>,
  batch = 1,
): Promise<number[]> {
  for (let attempt = 0; ; attempt++) {
    const statuses: number[] = [];
    while (statuses.length < 2 * limit && !statuses.includes(429)) {
      const size = Math.min(batch, 2 * limit - statuses.length);
      const replies = await Promise.all(Array.from({ length: size }, send));
      for (const reply of replies) {
        statuses.push(reply.status);
        if (reply.status === 429)
          expect(reply.body["error"]).toBe("too-many-tries");
      }
    }
    if (statuses[0] !== 429 || attempt === 1) return statuses;
    await new Promise((resolve) => setTimeout(resolve, 61_000));
  }
}

for (const [kind, method, path, batch, reached] of [
  ["report", "POST", () => `/api/requests/${madeUp()}/report`, 1, [400]],
  ["file", "POST", () => `/api/requests/${madeUp()}/files`, 20, [400]],
  ["ask", "POST", () => "/api/requests", 1, [400]],
  // Last: it refuses this machine's every call for a minute.
  ["api", "GET", () => `/api/requests/${madeUp()}`, 50, [404]],
] as const) {
  test(`a visitor's ${kind} calls are refused soon after ${String(defaultPlan.rates[kind])} a minute`, async () => {
    const limit = defaultPlan.rates[kind];
    const statuses = await untilRefused(
      limit,
      () =>
        call(method, path(), method === "POST" ? {} : undefined, {
          wait: false,
        }),
      batch,
    );
    const before = statuses.slice(0, statuses.indexOf(429));
    console.log(`${kind}: refused after ${String(before.length)} calls`);
    expect(statuses, `${String(statuses.length)} calls`).toContain(429);
    expect(before.length).toBeGreaterThan(0); // positive control: calls reached the API first
    expect(
      before.every((status) => (reached as readonly number[]).includes(status)),
    ).toBe(true);
  });
}
