// storage.ts against a real S3-compatible bucket (Garage, from scripts/test-unit.ts). Node can read
// every header, so CORS is tested in a browser, not here.
import assert from "node:assert/strict";
import { request } from "node:http";
import { test } from "node:test";
import { AwsClient } from "aws4fetch";
import {
  lifecycleConfiguration,
  otherBuckets,
  putBucketLifecycle,
} from "../src/setup.ts";
import { s3Storage } from "../src/storage.ts";
import { escapeXml, xmlValues } from "../src/xml.ts";
import { putParts, randomBytes, s3Config, uploadsUnder } from "./helpers.ts";

const storage = s3Storage(s3Config());
const prefix = `files/storage-test-${String(Date.now())}-${String(Math.random()).slice(2)}/`;
const MiB = 1024 * 1024;

async function upload(key: string, parts: readonly Uint8Array<ArrayBuffer>[]) {
  const uploadId = await storage.startUpload(key);
  const etags: string[] = [];
  for (const [index, part] of parts.entries()) {
    const url = await storage.partUrl(
      key,
      uploadId,
      index + 1,
      part.length,
      60,
    );
    etags.push(...(await putParts([url], part, part.length)));
  }
  return { uploadId, etags };
}

test("a multipart upload: parts, join, size, ranged read, list, remove", async () => {
  const key = `${prefix}round-trip`;
  const first = randomBytes(5 * MiB);
  const last = randomBytes(1000);
  const { uploadId, etags } = await upload(key, [first, last]);
  assert.equal(await storage.finishUpload(key, uploadId, etags), true);
  assert.equal(await storage.size(key), first.length + last.length);

  const url = await storage.downloadUrl(key, 60);
  const ranged = await fetch(url, {
    headers: {
      range: `bytes=${String(first.length - 2)}-${String(first.length + 1)}`,
    },
  });
  assert.equal(ranged.status, 206);
  assert.deepEqual(
    new Uint8Array(await ranged.arrayBuffer()),
    new Uint8Array([...first.subarray(-2), ...last.subarray(0, 2)]),
  );
  const whole = new Uint8Array(await (await fetch(url)).arrayBuffer());
  assert.deepEqual(whole, new Uint8Array([...first, ...last]));

  assert.deepEqual(await storage.list(prefix), [key]);
  await storage.remove(key);
  assert.equal(await storage.size(key), undefined);
  assert.deepEqual(await storage.list(prefix), []); // it listed the key above
});

// Seen failing on 2026-12-22 with every part copied from the start, and with a failed copy's upload left.
test("a copy inside the bucket, in parts, is the same bytes; one that fails leaves nothing behind (D73)", async () => {
  const from = `${prefix}copied`;
  const to = `held/${prefix}copied`;
  const parts = [randomBytes(5 * MiB), randomBytes(5 * MiB), randomBytes(77)];
  const { uploadId, etags } = await upload(from, parts);
  assert.equal(await storage.finishUpload(from, uploadId, etags), true);
  const size = 10 * MiB + 77;
  await storage.copy(from, to, size, 5 * MiB);
  const read = async (key: string) =>
    new Uint8Array(
      await (await fetch(await storage.downloadUrl(key, 60))).arrayBuffer(),
    );
  const whole = Buffer.concat(parts);
  assert.ok(whole.equals(await read(to)));
  assert.ok(whole.equals(await read(from))); // the first one stays
  await storage.remove(to);

  // In one part, as nearly every file is.
  await storage.copy(from, to, size);
  assert.ok(whole.equals(await read(to)));
  await storage.remove(to);

  await assert.rejects(
    storage.copy(`${prefix}not-there`, to, size),
    /^StorageError: copy/,
  );
  assert.equal(await storage.size(to), undefined);
  assert.deepEqual(await uploadsUnder(to), []);
  await storage.remove(from);
});

/** The sizes of the parts the bucket holds for an upload (S3 ListParts), read with the test's own key. */
async function storedParts(key: string, uploadId: string): Promise<number[]> {
  const config = s3Config();
  const client = new AwsClient({ ...config, service: "s3", retries: 0 });
  const url = new URL(`${config.endpoint}/${config.bucket}/${key}`);
  url.searchParams.set("uploadId", uploadId);
  const response = await client.fetch(url.toString());
  assert.equal(response.status, 200);
  return xmlValues(await response.text(), "Size").map(Number);
}

// Seen failing on 2026-12-17 with Content-Length left unsigned (allHeaders: false): the bucket took a
// part one byte longer (200).
test("a part URL accepts only the length it was signed for", async () => {
  const key = `${prefix}signed-length`;
  const uploadId = await storage.startUpload(key);
  const size = 5 * MiB;
  const url = await storage.partUrl(key, uploadId, 1, size, 60);
  for (const wrong of [size + 1, size - 1, 1]) {
    // The bucket may answer 403 before reading the body and close the connection, which fetch
    // reports as a network error. Either way the part is refused; the bucket's list below says so.
    const status = await fetch(url, {
      method: "PUT",
      body: randomBytes(wrong),
    }).then(
      async (response) => {
        await response.body?.cancel();
        return response.status;
      },
      () => "closed",
    );
    assert.ok(
      status === 403 || status === "closed",
      `a ${String(wrong)}-byte part: ${String(status)}`,
    );
  }
  assert.deepEqual(await storedParts(key, uploadId), []);
  const right = await fetch(url, { method: "PUT", body: randomBytes(size) });
  await right.body?.cancel();
  assert.equal(right.status, 200); // positive control
  assert.deepEqual(await storedParts(key, uploadId), [size]);
  await storage.abortUpload(key, uploadId);
});

/** What a proxy in front of the bucket does: sends the request on to `endpoint`, with its own Host. */
function viaProxy(
  method: string,
  url: URL,
  endpoint: string,
  body?: Uint8Array,
): Promise<{ status: number; etag: string; body: Buffer }> {
  const to = new URL(endpoint);
  return new Promise((resolve, reject) => {
    const sent = request(
      {
        method,
        host: to.hostname,
        port: to.port,
        path: url.pathname + url.search,
        headers: {
          host: url.host,
          ...(body && { "content-length": String(body.length) }),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          resolve({
            status: response.statusCode ?? 0,
            etag: response.headers.etag ?? "",
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    sent.on("error", reject);
    sent.end(body);
  });
}

// The Docker setup (docs/SELF-HOSTING.md): browsers reach the bucket through a proxy at another address,
// the server reaches it directly. The public address never resolves (.invalid), so a server call sent
// there would fail. Seen failing on 2026-12-18 with partUrl and downloadUrl signing for `endpoint`.
test("with a public endpoint, part and download URLs are signed for it; the server's own calls go to the endpoint", async () => {
  const config = s3Config();
  const publicEndpoint = "https://files.example.invalid";
  const behind = s3Storage({ ...config, publicEndpoint });
  const key = `${prefix}public-endpoint`;
  const content = randomBytes(10);
  const uploadId = await behind.startUpload(key);
  const partUrl = new URL(await behind.partUrl(key, uploadId, 1, 10, 60));
  assert.equal(partUrl.origin, publicEndpoint);
  const put = await viaProxy("PUT", partUrl, config.endpoint, content);
  assert.equal(put.status, 200, put.body.toString());
  assert.ok(put.etag);
  assert.equal(await behind.finishUpload(key, uploadId, [put.etag]), true);
  assert.equal(await behind.size(key), 10);
  const downloadUrl = new URL(await behind.downloadUrl(key, 60));
  assert.equal(downloadUrl.origin, publicEndpoint);
  const got = await viaProxy("GET", downloadUrl, config.endpoint);
  assert.equal(got.status, 200);
  assert.deepEqual(new Uint8Array(got.body), content);
  await behind.remove(key);
  assert.equal(await storage.size(key), undefined);
});

// The Docker setup gives its bucket these rules (selfhost/setup.ts). The bucket reads them back as set.
test("the bucket takes the lifecycle rules: files after 7 days, unfinished uploads after 1", async () => {
  const config = s3Config();
  await putBucketLifecycle(config, lifecycleConfiguration());
  const client = new AwsClient({ ...config, service: "s3", retries: 0 });
  const response = await client.fetch(
    `${config.endpoint}/${config.bucket}?lifecycle`,
  );
  const text = await response.text();
  assert.equal(response.status, 200, text);
  assert.deepEqual(xmlValues(text, "Prefix"), ["files/", "files/"]);
  assert.deepEqual(xmlValues(text, "Days"), ["7"]);
  assert.deepEqual(xmlValues(text, "DaysAfterInitiation"), ["1"]);
});

// Seen failing on 2026-12-17 with X-Amz-Expires not set (aws4fetch then signs for a day): the stale URL
// still read.
test("a download URL stops working when it expires", async () => {
  const key = `${prefix}expiry`;
  const { uploadId, etags } = await upload(key, [randomBytes(10)]);
  assert.equal(await storage.finishUpload(key, uploadId, etags), true);
  const url = await storage.downloadUrl(key, 1);
  const fresh = await fetch(url);
  await fresh.body?.cancel();
  assert.equal(fresh.status, 200); // positive control
  await new Promise((resolve) => setTimeout(resolve, 2500));
  const stale = await fetch(url);
  await stale.body?.cancel();
  assert.ok(stale.status >= 400, `status ${String(stale.status)}`);
  assert.equal(new URL(url).searchParams.get("X-Amz-Expires"), "1");
  await storage.remove(key);
});

// Seen failing on 2026-12-17 with finishUpload always reporting success.
test("finishing with a wrong ETag is refused", async () => {
  const key = `${prefix}etag`;
  const { uploadId, etags } = await upload(key, [randomBytes(10)]);
  assert.equal(
    await storage.finishUpload(key, uploadId, [
      '"0123456789abcdef0123456789abcdef"',
    ]),
    false,
  );
  assert.equal(await storage.finishUpload(key, uploadId, etags), true); // positive control
  await storage.remove(key);
});

test("aborting or removing what is not there is not an error", async () => {
  const key = `${prefix}absent`;
  await storage.remove(key);
  const uploadId = await storage.startUpload(key);
  await storage.abortUpload(key, uploadId);
  await storage.abortUpload(key, uploadId);
  assert.equal(await storage.size(key), undefined);
});

test("XML values are read and escaped", () => {
  const text = `<a>&lt;x&gt; &amp; &quot;y&quot; &apos;z&apos; &#65;&#x42;</a><b>2</b><a>3</a>`;
  assert.deepEqual(xmlValues(text, "a"), [`<x> & "y" 'z' AB`, "3"]);
  assert.deepEqual(xmlValues(text, "c"), []);
  assert.equal(
    escapeXml(`<"a"&'b'>`),
    "&lt;&quot;a&quot;&amp;&apos;b&apos;&gt;",
  );
});

// scripts/deploy.ts refuses a Worker's keys that see other buckets (ARCHITECTURE.md, "Hosted
// infrastructure"). Garage's main test key owns both test buckets; its second key reaches one.
// Seen failing on 2026-12-18 with otherBuckets counting no bucket: the two-bucket key then saw 0.
test("keys for one bucket see no other; keys for two see the other; wrong keys are refused", async () => {
  const oneBucket = {
    ...s3Config(),
    accessKeyId: process.env["S3_ONE_BUCKET_ACCESS_KEY_ID"] ?? "",
    secretAccessKey: process.env["S3_ONE_BUCKET_SECRET_ACCESS_KEY"] ?? "",
  };
  assert.notEqual(oneBucket.accessKeyId, "");
  assert.equal(await otherBuckets(oneBucket), 0);
  assert.equal(await otherBuckets(s3Config()), 1);
  await assert.rejects(
    otherBuckets({ ...oneBucket, secretAccessKey: "0".repeat(64) }),
    /cannot read/,
  );
});
