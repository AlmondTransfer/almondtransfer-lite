// The app on the Workers runtime, built by wrangler from wrangler.jsonc as a deploy builds it, with a D1
// database on this machine and the throwaway Garage bucket (scripts/test-unit.ts): the pages and their
// headers, and files sent and received through the API by the client. Needs `pnpm build` first.
//
// Seen failing on 2026-12-18:
// - "the pages": without _headers in the build, nosniff was missing; with every path sent to the API, a
//   missing page got the API's JSON 404 (until the test checked that, this break went unnoticed).
// - "files go up": with D1's BLOBs left as arrays of numbers, the API answered server-error.
// - "the pages", the app's own: on 2026-12-18, with Workers' single-page handling, /_headers answered
//   200 with the app; with the Worker's page routing removed, /how answered 404; with the cache rules
//   left out of _headers, the page's Cache-Control was Workers' own; with /report left out of
//   pages.ts, it answered 404. (Leaving /faq out of run_worker_first changes nothing: an address with
//   no file reaches the Worker anyway.)
// - "every minute": with worker.ts's scheduled handler not running the sweep; and with the cron
//   trigger left out of wrangler.jsonc.
// - "the pages", its script: with the policy naming the hash of other text.
// - "counts each visitor": with the Worker ignoring CF-Connecting-IP (another address was refused); and
//   with no limiter (no refusal).
// - "the pages": on 2026-12-19, with the Worker not marking link pages noindex; with every page marked;
//   and with the page's description left out. Then, with /app's rule left out of _headers (the pages
//   got Workers' own Cache-Control); and with no fallback to app.html for a page not drawn at deploy
//   (/how answered 404). On 2026-12-22, with share links' pages not marked noindex.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { bodySize } from "@almondtransfer-lite/crypto";
import { d1Sql, type D1Database } from "@almondtransfer-lite/server/d1";
import { defaultPlan } from "@almondtransfer-lite/server/plan";
import { sql } from "@almondtransfer-lite/server/sql";
import { s3Storage } from "@almondtransfer-lite/server/storage";
import ts from "typescript";
import { createTestHarness } from "wrangler";
import {
  apiAt,
  ClientError,
  createRequest,
  deleteRequest,
  downloadFile,
  listFiles,
  newDeliveryId,
  openRequest,
  sendFile,
  type Api,
} from "../src/index.ts";

const read = (name: string) => {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set: run the tests with pnpm test:unit`);
  return value;
};

const server = createTestHarness({
  root: new URL("../../../", import.meta.url).pathname,
  workers: [
    {
      configPath: "wrangler.jsonc",
      vars: {
        S3_ENDPOINT: read("S3_ENDPOINT"),
        S3_REGION: read("S3_REGION"),
        S3_BUCKET: read("S3_BUCKET"),
      },
      secrets: {
        S3_ACCESS_KEY_ID: read("S3_ACCESS_KEY_ID"),
        S3_SECRET_ACCESS_KEY: read("S3_SECRET_ACCESS_KEY"),
      },
    },
  ],
});
let api: Api;

before(async () => {
  const { url } = await server.listen();
  await server.getWorker().applyD1Migrations("DB");
  api = apiAt(url.origin);
});
after(async () => {
  await server.close();
});

const choices = {
  name: "Q4 receipts",
  message: "Please send your files.",
  expiresIn: 3600,
  maxBytes: 5 * 1024 ** 3,
  maxFiles: 50,
  downloadsPerFile: 5,
};

function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(length);
  for (let offset = 0; offset < length; offset += 65536)
    crypto.getRandomValues(
      out.subarray(offset, Math.min(offset + 65536, length)),
    );
  return out;
}

test("the pages are served with the same safe headers as on Node", async () => {
  const home = await server.fetch("/");
  assert.equal(home.status, 200);
  const homeText = await home.text();
  assert.match(homeText, /<title>Almond Transfer Lite<\/title>/);
  assert.match(
    homeText,
    /<meta\s+name="description"\s+content="Share files, or ask anyone for theirs, with one link\./,
  );
  assert.equal(home.headers.get("x-robots-tag"), null);
  assert.equal(home.headers.get("cache-control"), "no-cache, no-transform");
  // The script is inside the page, named by its hash in the page's policy, so the page and its code
  // always come from the same version (D49).
  const script = /<script type="module">([^]*?)<\/script>/.exec(homeText)?.[1];
  assert.ok(
    script !== undefined && script.length > 1000,
    "the page holds its script",
  );
  const hash = createHash("sha384").update(script).digest("base64");
  assert.ok(
    homeText.includes(`script-src 'sha384-${hash}';`),
    "named in the policy",
  );
  assert.doesNotMatch(homeText, /<script[^>]* src=|\/assets\//);
  assert.equal(home.headers.get("x-content-type-options"), "nosniff");
  assert.equal(home.headers.get("referrer-policy"), "no-referrer");
  assert.equal(
    home.headers.get("content-security-policy"),
    "frame-ancestors 'none'",
  );
  const settings = await server.fetch("/_headers");
  assert.equal(settings.status, 404);
  assert.doesNotMatch(await settings.text(), /X-Content-Type-Options/);
  // A missing page is the pages' own 404, not the API's.
  const missing = await server.fetch("/missing.js");
  assert.equal(missing.status, 404);
  assert.doesNotMatch(
    missing.headers.get("content-type") ?? "",
    /application\/json/,
  );
  await missing.body?.cancel();
  // The app's own pages are app.html in a build not drawn at deploy (D67), with the same headers; any
  // other unknown path is not.
  const id = "AbCdEfGhIjKlMnOpQrSt_-";
  for (const path of [
    "/ask",
    "/how",
    "/faq",
    "/report",
    "/terms",
    "/privacy",
    `/r/${id}`,
    `/o/${id}`,
    `/s/${id}`,
    `/m/${id}`,
    `/e/${id}`,
  ]) {
    const page = await server.fetch(path);
    assert.equal(page.status, 200, path);
    assert.equal(
      page.headers.get("cache-control"),
      "no-cache, no-transform",
      path,
    );
    assert.match(
      await page.text(),
      /<title>Almond Transfer Lite<\/title>/,
      path,
    );
    assert.equal(page.headers.get("x-content-type-options"), "nosniff", path);
    assert.equal(
      page.headers.get("content-security-policy"),
      "frame-ancestors 'none'",
      path,
    );
    // A link's page is not to be listed by search engines; the others may be.
    assert.equal(
      page.headers.get("x-robots-tag"),
      /^\/[rosme]\//.test(path) ? "noindex" : null,
      path,
    );
  }
  for (const path of [
    "/r/short",
    `/x/${id}`,
    "/faq/",
    "/terms/",
    "/reports",
    "/nothing",
  ]) {
    const other = await server.fetch(path);
    assert.equal(other.status, 404, path);
    await other.body?.cancel();
  }
  const api = await server.fetch("/api/missing");
  assert.equal(api.status, 404);
  assert.deepEqual(await api.json(), { error: "not-found" });
});

test("files go up and come back through the Worker and D1", async () => {
  const created = await createRequest(api, choices);
  const opened = await openRequest(api, created.requestId, created.linkKey);
  assert.deepEqual(opened.note, {
    name: choices.name,
    message: choices.message,
  });
  // A file that fills two parts and one byte more, so a third part follows.
  let twoParts = 2 * defaultPlan.partSize;
  while (bodySize(twoParts) > 2 * defaultPlan.partSize) twoParts--;
  const contents = [0, 1000, twoParts + 1].map(randomBytes);
  for (const [index, bytes] of contents.entries())
    await sendFile(
      api,
      opened,
      {
        name: `file-${String(index)}.bin`,
        type: "application/octet-stream",
        size: bytes.length,
        stream: () => new Blob([bytes]).stream(),
      },
      { deliveryId: newDeliveryId(), path: "" },
    );

  const received = await listFiles(api, created.requestId, created.secret);
  assert.equal(received.failed, 0);
  assert.deepEqual(
    received.files.map((file) => file.card.name),
    ["file-0.bin", "file-1.bin", "file-2.bin"],
  );
  for (const [index, file] of received.files.entries()) {
    const stream = await downloadFile(api, file, created.secret);
    const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    assert.deepEqual(bytes, contents[index]);
  }

  await deleteRequest(api, created.requestId, created.secret);
  await assert.rejects(listFiles(api, created.requestId, created.secret));
});

test("every minute, the sweep removes from the bucket what has expired", async () => {
  // A deploy takes the schedule from wrangler.jsonc (scripts/deploy.ts).
  const config = ts.parseConfigFileTextToJson(
    "wrangler.jsonc",
    readFileSync(new URL("../../../wrangler.jsonc", import.meta.url), "utf8"),
  ).config as { triggers?: unknown };
  assert.deepEqual(config.triggers, { crons: ["* * * * *"] });

  const created = await createRequest(api, choices);
  const opened = await openRequest(api, created.requestId, created.linkKey);
  const bytes = randomBytes(1000);
  await sendFile(
    api,
    opened,
    {
      name: "expiring.bin",
      type: "application/octet-stream",
      size: bytes.length,
      stream: () => new Blob([bytes]).stream(),
    },
    { deliveryId: newDeliveryId(), path: "" },
  );
  const storage = s3Storage({
    endpoint: read("S3_ENDPOINT"),
    region: read("S3_REGION"),
    bucket: read("S3_BUCKET"),
    accessKeyId: read("S3_ACCESS_KEY_ID"),
    secretAccessKey: read("S3_SECRET_ACCESS_KEY"),
  });
  const prefix = `files/${created.requestId}/`;
  assert.equal((await storage.list(prefix)).length, 1);

  // The Worker keeps real time: the file is made to have expired instead.
  const worker = server.getWorker<{ DB: D1Database }>();
  await d1Sql((await worker.getEnv()).DB).batch([
    sql(
      `UPDATE files SET expires_at = 1 WHERE request_id = ?`,
      created.requestId,
    ),
  ]);
  const result = await worker.scheduled({
    cron: "* * * * *",
    scheduledTime: new Date(),
  });
  assert.equal(result.outcome, "ok");
  assert.deepEqual(await storage.list(prefix), []);
});

test("the Worker counts each visitor by the address Cloudflare gives, with Cloudflare's rate limits", async () => {
  const from = (address: string): Api => ({
    base: api.base,
    fetch: (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set("CF-Connecting-IP", address);
      return fetch(input, { ...init, headers });
    },
  });
  // The limit is counted in windows of a minute: if one ends during the loop, the refusal comes later,
  // but never before the limit and never after twice the limit.
  const limit = defaultPlan.rates.ask;
  let made = 0;
  let refusal = "";
  while (made <= 2 * limit && refusal === "") {
    try {
      await createRequest(from("203.0.113.9"), choices);
      made++;
    } catch (error) {
      refusal = error instanceof ClientError ? error.code : String(error);
    }
  }
  assert.equal(refusal, "too-many-tries");
  assert.ok(made >= limit && made <= 2 * limit, String(made));
  // Another address may.
  assert.ok((await createRequest(from("203.0.113.10"), choices)).requestId);
});
