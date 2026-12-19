// A deployed instance, in a real browser: a file goes up to its bucket and comes back from its origin, and
// the bucket's CORS rule serves that origin and refuses another. Only a browser enforces CORS, so this is
// the evidence that the bucket's rule works (ARCHITECTURE.md, "Upload path"). Run with pnpm test:deployed.
//
// Seen failing on 2026-12-18 against staging, both refusal tests in all three engines, with OTHER set to
// the instance's origin: the "other" upload and download then worked, as they would if the bucket allowed
// any origin.
import { expect, type Page } from "@playwright/test";
import { s3Storage } from "../../packages/server/src/storage.ts";
import {
  inPage,
  openTestPage,
  origin,
  outcome,
  setting,
  test,
  withCheck,
} from "./page.ts";

const MiB = 2 ** 20;
// Another origin, served by Playwright inside the browser like the test page; the name is reserved, so
// it is never looked up.
const OTHER = "https://other-origin.example";
// What each engine's fetch throws when CORS stops it (Chromium adds a stack on the next lines). The pages
// at both origins are the same, CSP included, so the bucket's answer to the origin is the difference.
const BLOCKED =
  /^page\.evaluate: (?:TypeError: )?(?:Failed to fetch|NetworkError when attempting to fetch resource\.|Load failed)$/m;

// The browser's own console messages about the bucket, logged as evidence of why a fetch was refused.
function bucketMessages(page: Page): string[] {
  const bucket = new URL(setting("S3_ENDPOINT")).host;
  const messages: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes(bucket))
      messages.push(message.text().replace(/\?[^\s'"]*/g, "?…"));
  });
  return messages;
}

const storage = () =>
  s3Storage({
    endpoint: setting("S3_ENDPOINT"),
    region: setting("S3_REGION"),
    bucket: setting("S3_BUCKET"),
    accessKeyId: setting("S3_ACCESS_KEY_ID"),
    secretAccessKey: setting("S3_SECRET_ACCESS_KEY"),
  });

test("a file goes up to the bucket and comes back, from the instance's origin", async ({
  page,
}) => {
  await openTestPage(page, origin);
  const size = 40 * MiB; // 3 parts of 16 MiB: two full, one partial
  expect(
    await inPage(page).runTransfer(size, withCheck({ remove: true })),
  ).toEqual({
    progress: 3,
    listed: 1,
    received: size,
    mismatchAt: -1,
    requestId: expect.any(String),
    removed: true,
  });
});

test("the bucket lets the instance's origin upload a part and read its ETag, and refuses another origin", async ({
  page,
}) => {
  const bucket = storage();
  const key = `cors-test/${crypto.randomUUID()}`;
  const uploadId = await bucket.startUpload(key);
  try {
    const url = await bucket.partUrl(key, uploadId, 1, 1024, 300);
    await openTestPage(page, origin);
    const ours = await outcome(inPage(page).probePut(url, 1024));
    await openTestPage(page, OTHER);
    const said = bucketMessages(page);
    const theirs = await outcome(inPage(page).probePut(url, 1024));
    console.log(
      `${test.info().project.name}, from ${OTHER}: ${said.join(" | ")}`,
    );
    // The bucket does send the ETag: Node, which ignores CORS, reads it.
    const direct = await fetch(url, {
      method: "PUT",
      body: new Uint8Array(1024),
    });
    expect(direct.status).toBe(200);
    expect(direct.headers.get("etag")).toBeTruthy();
    expect(ours).toEqual({
      result: { status: 200, etag: direct.headers.get("etag") },
    });
    expect(theirs).toEqual({
      refused: expect.stringMatching(BLOCKED),
    });
  } finally {
    await bucket.abortUpload(key, uploadId);
  }
});

test("the bucket lets the instance's origin make ranged downloads, and refuses another origin", async ({
  page,
}) => {
  const bucket = storage();
  const key = `cors-test/${crypto.randomUUID()}`;
  const uploadId = await bucket.startUpload(key);
  const put = await fetch(await bucket.partUrl(key, uploadId, 1, 1000, 300), {
    method: "PUT",
    body: new Uint8Array(1000),
  });
  expect(
    await bucket.finishUpload(key, uploadId, [put.headers.get("etag") ?? ""]),
  ).toBe(true);
  try {
    const url = await bucket.downloadUrl(key, 300);
    await openTestPage(page, origin);
    const ours = await outcome(inPage(page).probeRange(url, "bytes=10-19"));
    await openTestPage(page, OTHER);
    const said = bucketMessages(page);
    const theirs = await outcome(inPage(page).probeRange(url, "bytes=10-19"));
    console.log(
      `${test.info().project.name}, from ${OTHER}: ${said.join(" | ")}`,
    );
    expect(ours).toEqual({
      result: { status: 206, contentRange: "bytes 10-19/1000", length: 10 },
    });
    expect(theirs).toEqual({
      refused: expect.stringMatching(BLOCKED),
    });
  } finally {
    await bucket.remove(key);
  }
});
