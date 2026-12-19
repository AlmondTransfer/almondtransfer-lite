// A file goes up and comes back in a real browser, through the app's server and a real S3-compatible
// bucket (Garage, started by scripts/test-browser.ts). Only a browser enforces CORS, so this is where the
// bucket's CORS rule is shown to let the page read what it needs (ARCHITECTURE.md, "Upload path").
//
// Seen failing on 2026-12-17, each in all three engines:
// - with the main bucket's rule hiding ETag: the transfer (etag-unreadable) and the ETag test.
// - with Content-Range not exposed: the ranged download test.
import { expect, test, type Page } from "@playwright/test";
import { s3Storage } from "../../packages/server/src/storage.ts";
import type { TransferPage } from "../../packages/client/test/browser/transfer-page.ts";

const MiB = 2 ** 20;

function setting(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set: run the tests with pnpm test:browser`);
  return value;
}
const endpoint = setting("S3_ENDPOINT");
const bucket = (name: string) =>
  s3Storage({
    endpoint,
    region: setting("S3_REGION"),
    bucket: name,
    accessKeyId: setting("S3_ACCESS_KEY_ID"),
    secretAccessKey: setting("S3_SECRET_ACCESS_KEY"),
  });

// The test page, served by the app's server like the app (scripts/test-browser.ts). Its CSP allows the
// bucket, as the app's will.
test.beforeEach(async ({ page }) => {
  const response = await page.goto("/transfer-test/");
  expect(response?.headers()["x-content-type-options"]).toBe("nosniff"); // from the app's server
  await page.waitForFunction(() => "runTransfer" in window);
});

const inPage = (page: Page) => ({
  runTransfer: (size: number) =>
    page.evaluate(
      (size) => (window as unknown as TransferPage).runTransfer(size),
      size,
    ),
  probePut: (url: string, size: number) =>
    page.evaluate(
      ([url, size]) => (window as unknown as TransferPage).probePut(url, size),
      [url, size] as const,
    ),
  probeRange: (url: string, range: string) =>
    page.evaluate(
      ([url, range]) =>
        (window as unknown as TransferPage).probeRange(url, range),
      [url, range] as const,
    ),
});

test("a file is sent, listed and downloaded through the server and the bucket", async ({
  page,
}) => {
  const size = 40 * MiB; // 3 parts of 16 MiB: two full, one partial
  const result = await inPage(page).runTransfer(size);
  expect(result).toEqual({
    progress: 3,
    listed: 1,
    received: size,
    mismatchAt: -1,
    requestId: expect.any(String),
    removed: false,
  });
});

// Without ETag exposed, the upload succeeds but the page cannot read the part's ETag, so it could never
// complete the file: the second bucket's rule shows that this test can tell the difference.
test("the bucket's CORS rule lets the page read each part's ETag", async ({
  page,
}) => {
  const seen: Record<string, unknown> = {};
  for (const name of [setting("S3_BUCKET"), setting("S3_BUCKET_NO_ETAG")]) {
    const storage = bucket(name);
    const key = `cors-test/${crypto.randomUUID()}`;
    const uploadId = await storage.startUpload(key);
    const url = await storage.partUrl(key, uploadId, 1, 1024, 300);
    const inBrowser = await inPage(page).probePut(url, 1024);
    // The bucket does send an ETag: Node, which ignores CORS, reads it.
    const again = await fetch(url, {
      method: "PUT",
      body: new Uint8Array(1024),
    });
    const etag = again.headers.get("etag");
    expect(again.status).toBe(200);
    expect(etag).toBeTruthy();
    seen[name] = { ...inBrowser, sent: etag };
    await storage.abortUpload(key, uploadId);
  }
  const sent = (name: string) => (seen[name] as { sent: string }).sent;
  expect(seen).toEqual({
    [setting("S3_BUCKET")]: {
      status: 200,
      etag: sent(setting("S3_BUCKET")),
      sent: sent(setting("S3_BUCKET")),
    },
    [setting("S3_BUCKET_NO_ETAG")]: {
      status: 200,
      etag: null,
      sent: sent(setting("S3_BUCKET_NO_ETAG")),
    },
  });
});

test("the bucket's CORS rule lets the page make ranged downloads", async ({
  page,
}) => {
  const storage = bucket(setting("S3_BUCKET"));
  const key = `cors-test/${crypto.randomUUID()}`;
  const uploadId = await storage.startUpload(key);
  const put = await fetch(await storage.partUrl(key, uploadId, 1, 1000, 300), {
    method: "PUT",
    body: new Uint8Array(1000),
  });
  expect(
    await storage.finishUpload(key, uploadId, [put.headers.get("etag") ?? ""]),
  ).toBe(true);
  const url = await storage.downloadUrl(key, 300);
  expect(await inPage(page).probeRange(url, "bytes=10-19")).toEqual({
    status: 206,
    contentRange: "bytes 10-19/1000",
    length: 10,
  });
  await storage.remove(key);
});
