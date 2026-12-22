// node.ts over real HTTP: the API and the built pages on one origin, and nothing outside the pages'
// directory.
//
// Seen failing on 2026-12-17:
// - "nothing outside": with the containment check removed, "/%2E%2E%2Fsecret.txt" was served; with the
//   check made without the path separator, "/..%2Fdist-other.txt" was; with bad escapes not caught,
//   "/%" answered 500.
// - "served with their types": with pages served for any method, POST /app.js answered 200; on
//   2026-12-18, with _headers served as a page, it answered 200.
// - "its bodies are capped": with the API's body cap off, an oversized body answered 400, not 413.
// - "served with their types": on 2026-12-18, with If-None-Match ignored, the unchanged page answered
//   200, not 304.
// - "the app's own pages": on 2026-12-19, with link pages not marked noindex; and with every page marked.
// - "the app's own pages": on 2026-12-18, with /report left out of pages.ts, it answered 404.
// - "the app's own pages": on 2026-12-18, with every path without an extension drawn from index.html
//   (this test failed, and so did "nothing outside"); with no page drawn from it, at /how.
// - "the app's own pages": on 2026-12-19, with /how answered from app.html though how.html was there;
//   with the pages without a file of their own answered from index.html; and with a drawn page cached
//   as other files are.
// - "each API call is counted": on 2026-12-18, with X-Forwarded-For believed without TRUST_PROXY; and
//   with it never believed. On 2026-12-21, with its first address believed, as before.
// - "the bot check's page": on 2026-12-18, with the check page served for every host; and with the
//   check host given the app's files and API.
// - "served with their types": on 2026-12-21, with _headers known by its path's text, as before: asked
//   for as "/assets/..%2F_headers", it was served.
// - "no request stops the server": on 2026-12-21, as main.ts was: "GET //" ended the process.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { nodeHandler } from "../src/node.ts";
import type { Limiter } from "../src/rate.ts";
import { newRequester, newServer } from "./helpers.ts";

const top = mkdtempSync(join(tmpdir(), "almond-node-test-"));
const pages = join(top, "dist");
mkdirSync(join(pages, "assets"), { recursive: true });
writeFileSync(join(pages, "index.html"), "<!doctype html><title>home</title>");
// The page every address without a file of its own is drawn from, and one drawn at deploy (D67).
writeFileSync(join(pages, "app.html"), "<!doctype html><title>app</title>");
writeFileSync(join(pages, "how.html"), "<!doctype html><title>how</title>");
writeFileSync(join(pages, "app.js"), "console.log(1);");
writeFileSync(join(pages, "assets", "a b.txt"), "spaced");
writeFileSync(join(pages, "_headers"), "/*\n  X-SETTINGS-NOT-A-PAGE: 1\n");
writeFileSync(join(top, "secret.txt"), "SECRET-OUTSIDE-THE-PAGES");
writeFileSync(join(top, "dist-other.txt"), "SECRET-NEXT-TO-THE-PAGES");

// A built check page (packages/web/build.ts, buildCheck), in a directory of its own.
const checkDir = join(top, "dist-check");
mkdirSync(checkDir);
writeFileSync(
  join(checkDir, "index.html"),
  "<!doctype html><title>check</title>",
);
writeFileSync(
  join(checkDir, "_headers"),
  "/*\n  Content-Security-Policy: frame-ancestors http://app.test\n  X-Content-Type-Options: nosniff\n",
);
const CHECK_HOST = "check.test";

const app = newServer();
let server: Server;
let port = 0;
let checkServer: Server;
let checkPort = 0;

before(async () => {
  server = createServer(nodeHandler(app.deps, pages));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
  checkServer = createServer(
    nodeHandler(app.deps, pages, false, { host: CHECK_HOST, dir: checkDir }),
  );
  await new Promise<void>((resolve) =>
    checkServer.listen(0, "127.0.0.1", resolve),
  );
  checkPort = (checkServer.address() as AddressInfo).port;
});
after(() => {
  server.close();
  checkServer.close();
  rmSync(top, { recursive: true, force: true });
});

/** A raw request, so the path reaches the server exactly as written (fetch would normalize it). */
function raw(
  method: string,
  path: string,
  body?: string,
  headers: Record<string, string> = {},
  at = port,
): Promise<{ status: number; headers: Record<string, unknown>; text: string }> {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      { host: "127.0.0.1", port: at, method, path, headers },
      (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => (text += chunk));
        response.on("end", () => {
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            text,
          });
        });
      },
    );
    outgoing.on("error", reject);
    outgoing.end(body);
  });
}

test("the built pages are served with their types and safe headers", async () => {
  const home = await raw("GET", "/");
  assert.equal(home.status, 200);
  assert.equal(home.text, "<!doctype html><title>home</title>");
  assert.equal(home.headers["content-type"], "text/html; charset=utf-8");
  assert.equal(home.headers["x-content-type-options"], "nosniff");
  assert.equal(
    home.headers["content-security-policy"],
    "frame-ancestors 'none'",
  );
  assert.equal(home.headers["x-robots-tag"], undefined);
  const script = await raw("GET", "/app.js");
  assert.equal(
    script.headers["content-type"],
    "text/javascript; charset=utf-8",
  );
  assert.equal((await raw("GET", "/assets/a%20b.txt")).text, "spaced");
  const head = await raw("HEAD", "/app.js");
  assert.deepEqual([head.status, head.text], [200, ""]);
  assert.equal((await raw("GET", "/missing.js")).status, 404);
  // For Workers, not a page, however its path is written.
  for (const path of ["/_headers", "//_headers", "/assets/..%2F_headers"]) {
    const settings = await raw("GET", path);
    assert.equal(settings.status, 404, path);
    assert.ok(!settings.text.includes("X-SETTINGS-NOT-A-PAGE"), path);
  }
  assert.equal((await raw("POST", "/app.js", "x")).status, 405);
  // As on Workers: pages are asked for again and answer 304 when unchanged; so are other files (D49).
  assert.equal(home.headers["cache-control"], "no-cache, no-transform");
  const etag = String(home.headers["etag"]);
  const again = await raw("GET", "/", undefined, { "if-none-match": etag });
  assert.deepEqual([again.status, again.text], [304, ""]);
  const changed = await raw("GET", "/", undefined, {
    "if-none-match": '"0-0"',
  });
  assert.equal(changed.status, 200);
  assert.equal(script.headers["cache-control"], "no-cache");
  assert.equal(home.headers["cross-origin-opener-policy"], "same-origin");
  assert.equal(home.headers["strict-transport-security"], "max-age=31536000");
});

test("the app's own pages are answered from their own files, or else app.html, and nothing else is", async () => {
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
    const page = await raw("GET", path);
    assert.equal(page.status, 200, path);
    assert.equal(page.headers["cache-control"], "no-cache, no-transform", path);
    assert.equal(
      page.text,
      `<!doctype html><title>${path === "/how" ? "how" : "app"}</title>`,
      path,
    );
    assert.equal(
      page.headers["content-security-policy"],
      "frame-ancestors 'none'",
    );
    // A link's page is not to be listed by search engines; the others may be.
    assert.equal(
      page.headers["x-robots-tag"],
      /^\/[rosme]\//.test(path) ? "noindex" : undefined,
      path,
    );
  }
  for (const path of [
    "/r/short",
    `/x/${id}`,
    `/r/${id}/more`,
    "/how/",
    "/faq/",
    "/terms/",
    "/reports",
    "/nothing",
  ])
    assert.equal((await raw("GET", path)).status, 404, path);
});

test("nothing outside the pages' directory is served", async () => {
  for (const path of [
    "/../secret.txt",
    "/%2e%2e/secret.txt",
    "/%2E%2E%2Fsecret.txt",
    "/assets/..%2F..%2Fsecret.txt",
    "/..%5csecret.txt",
    "/..%2Fdist-other.txt",
    "/%00",
    "/%",
  ]) {
    const reply = await raw("GET", path);
    assert.equal(reply.status, 404, path);
    assert.ok(!reply.text.includes("SECRET"), path);
  }
  assert.equal((await raw("GET", "/assets/a%20b.txt")).status, 200); // positive control
});

test("the API answers on the same origin, and its bodies are capped", async () => {
  const requester = await newRequester();
  const body = JSON.stringify(requester.createBody());
  const json = { "content-type": "application/json" };
  const created = await raw("POST", "/api/requests", body, json);
  assert.equal(created.status, 201);
  assert.equal(created.headers["cache-control"], "no-store");
  const { requestId } = JSON.parse(created.text) as { requestId: string };
  assert.equal((await raw("GET", `/api/requests/${requestId}`)).status, 200);
  assert.equal((await raw("GET", "/api/nothing")).status, 404);
  const big = await raw(
    "POST",
    "/api/requests",
    " ".repeat(64 * 1024 + 1),
    json,
  );
  assert.equal(big.status, 413);
});

test("each API call is counted for the connection's address, or behind a proxy for the one it gives", async () => {
  const seen: string[] = [];
  const limiter: Limiter = {
    allow: (kind, visitor) => {
      seen.push(`${kind} ${visitor}`);
      return Promise.resolve(true);
    },
  };
  // The visitor wrote the first; the proxy added the address it saw.
  const forwarded = { "x-forwarded-for": "10.0.0.1, 198.51.100.1" };
  for (const trustProxy of [false, true]) {
    const direct = createServer(
      nodeHandler({ ...app.deps, limiter }, pages, trustProxy),
    );
    await new Promise<void>((resolve) =>
      direct.listen(0, "127.0.0.1", resolve),
    );
    const at = (direct.address() as AddressInfo).port;
    assert.equal(
      (await raw("GET", "/api/nothing", undefined, forwarded, at)).status,
      404,
    );
    assert.equal(
      (await raw("GET", "/app.js", undefined, forwarded, at)).status,
      200,
    );
    direct.close();
  }
  // Pages are not counted; the proxy's header is believed only when the instance says to.
  assert.deepEqual(seen, ["api 127.0.0.1", "api 198.51.100.1"]);
});

test("the bot check's page is served for its own host alone, with its headers, and nothing else is served there", async () => {
  const at = { host: CHECK_HOST };
  const page = await raw("GET", "/", undefined, at, checkPort);
  assert.equal(page.status, 200);
  assert.equal(page.text, "<!doctype html><title>check</title>");
  assert.equal(page.headers["content-type"], "text/html; charset=utf-8");
  assert.equal(
    page.headers["content-security-policy"],
    "frame-ancestors http://app.test",
  );
  assert.equal(page.headers["x-content-type-options"], "nosniff");
  const head = await raw("HEAD", "/", undefined, at, checkPort);
  assert.deepEqual([head.status, head.text], [200, ""]);
  for (const [method, path] of [
    ["GET", "/app.js"],
    ["GET", "/how"],
    ["GET", "/index.html"],
    ["GET", "/_headers"],
    ["POST", "/api/requests"],
    ["POST", "/"],
  ] as const) {
    const body = method === "POST" ? "{}" : undefined;
    const other = await raw(method, path, body, at, checkPort);
    assert.equal(other.status, 404, `${method} ${path}`);
    assert.ok(!other.text.includes("home") && !other.text.includes("console"));
  }
  // The same server, asked for any other host, is the app (positive control).
  const home = await raw("GET", "/", undefined, {}, checkPort);
  assert.equal(home.text, "<!doctype html><title>home</title>");
  assert.equal(
    home.headers["content-security-policy"],
    "frame-ancestors 'none'",
  );
  const elsewhere = await raw(
    "GET",
    "/",
    undefined,
    { host: "check.test.evil" },
    checkPort,
  );
  assert.equal(elsewhere.text, "<!doctype html><title>home</title>");
  // A server without the check never serves its page.
  assert.equal(
    (await raw("GET", "/", undefined, at)).text,
    "<!doctype html><title>home</title>",
  );
});

/** Writes `text` to a port as it is, and returns the first line answered, or "" if none came. */
function wire(at: number, text: string, hangUp = false): Promise<string> {
  return new Promise((resolve) => {
    let got = "";
    const socket = connect(at, "127.0.0.1", () => {
      socket.write(text, () => {
        if (hangUp) socket.destroy();
      });
    });
    socket.setTimeout(5_000, () => socket.destroy());
    socket.on("data", (chunk) => {
      got += chunk.toString("latin1");
      socket.end();
    });
    socket.on("error", () => undefined); // a refused or cut connection answers ""
    socket.on("close", () => {
      resolve(got.split("\r\n")[0] ?? "");
    });
  });
}

test("no request stops the server: main.ts, as it runs, answers odd ones and goes on", async () => {
  const free = createServer();
  await new Promise<void>((resolve) => free.listen(0, "127.0.0.1", resolve));
  const at = (free.address() as AddressInfo).port;
  await new Promise((resolve) => free.close(resolve));
  const main = new URL("../src/main.ts", import.meta.url).pathname;
  const run = spawn(process.execPath, [main], {
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(at),
      DATABASE: ":memory:",
      STATIC_DIR: pages,
      CHECK_DIR: checkDir,
      CHECK_HOST,
    },
  });
  let said = "";
  run.stdout.on("data", (chunk: Buffer) => (said += chunk.toString()));
  run.stderr.on("data", (chunk: Buffer) => (said += chunk.toString()));
  try {
    const up = () => wire(at, "GET / HTTP/1.1\r\nHost: app.test\r\n\r\n");
    for (let i = 0; i < 100 && !(await up()).includes("200"); i++)
      await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(await up(), "HTTP/1.1 200 OK", said);

    const targets = [
      ["//", "200|404"], // the first page, or nothing at the check page's host
      ["///", "200|404"],
      ["/\\", "200|404"],
      ["//[", "404"],
      ["//app.test/", "404"],
      ["//app.test/api/ping", "404"],
      ["http://", "400"],
      ["http://app.test/", "400"],
      ["*", "400"],
    ] as const;
    for (const host of ["app.test", CHECK_HOST, "[", ""])
      for (const [target, status] of targets) {
        const answer = await wire(
          at,
          `GET ${target} HTTP/1.1\r\nHost: ${host}\r\n\r\n`,
        );
        assert.match(
          answer,
          new RegExp(`^HTTP/1\\.1 (${status}) `),
          `${target} at "${host}"\n${said}`,
        );
      }
    // A sender who hangs up in the middle of a call, before and after it is answered.
    const cut =
      "POST /api/requests HTTP/1.1\r\nHost: app.test\r\nContent-Type: application/json\r\nContent-Length: 500\r\n\r\n{";
    await wire(at, cut, true);
    await wire(at, "GET /app.js HTTP/1.1\r\nHost: app.test\r\n\r\n", true);
    await new Promise((resolve) => setTimeout(resolve, 200));

    assert.equal(run.exitCode, null, said);
    assert.equal(await up(), "HTTP/1.1 200 OK", said);
    // The API answers and is logged by its path, without what follows it.
    assert.equal(
      await wire(
        at,
        "GET /api/nothing?MARKER-QUERY HTTP/1.1\r\nHost: app.test\r\n\r\n",
      ),
      "HTTP/1.1 404 Not Found",
    );
    assert.match(said, /^GET \/api\/nothing 404$/m);
    assert.ok(!said.includes("MARKER-QUERY"), said);
  } finally {
    run.kill();
  }
});
