// The page half of tests/browser/transfer.spec.ts and tests/deployed/: a request made, a file sent, listed
// and downloaded in a browser tab, through the app's server and the bucket, as the app will do it.
import { Pattern } from "../../../crypto/test/browser/pattern.ts";
import {
  apiAt,
  createRequest,
  deleteRequest,
  downloadFile,
  listFiles,
  newDeliveryId,
  openRequest,
  sendFile,
} from "../../src/index.ts";

export interface TransferResult {
  progress: number;
  listed: number;
  received: number;
  mismatchAt: number;
  requestId: string;
  removed: boolean;
}

export interface TransferOptions {
  /** Call the test's window.sample(at) every this many bytes sent, then received (at counts both). */
  sampleEvery?: number;
  /** Delete the request, and with it the file, once it has been checked. */
  remove?: boolean;
  /** The bot check's token, for an instance with the check (D54): Cloudflare's test token on staging. */
  check?: string;
}

type Sampler = (at: number) => Promise<void>;

async function runTransfer(
  size: number,
  options: TransferOptions = {},
): Promise<TransferResult> {
  if (size % 4 !== 0) throw new Error("the pattern needs whole words");
  const api = apiAt(""); // the page's own origin
  const created = await createRequest(
    api,
    {
      name: "Browser test",
      message: "",
      expiresIn: 3600,
      maxBytes: 5 * 2 ** 30,
      maxFiles: 1,
      downloadsPerFile: 1,
    },
    options.check,
  );
  const opened = await openRequest(api, created.requestId, created.linkKey);
  const { sampleEvery } = options;
  const sample = (window as unknown as { sample?: Sampler }).sample;
  if (sampleEvery !== undefined && !sample)
    throw new Error("sampleEvery needs window.sample");
  let samples = Promise.resolve();
  let nextSample = sampleEvery ?? Infinity;
  const sampleAt = (at: number) => {
    while (sample && at >= nextSample) {
      const point = nextSample;
      samples = samples.then(() => sample(point));
      nextSample += sampleEvery ?? Infinity;
    }
  };

  const produce = new Pattern();
  let produced = 0;
  const file = {
    name: "pattern.bin",
    type: "application/octet-stream",
    size,
    stream: () =>
      new ReadableStream<Uint8Array>({
        pull(controller) {
          if (produced >= size) {
            controller.close();
            return;
          }
          const piece = new Uint8Array(Math.min(1 << 20, size - produced));
          produce.fill(piece);
          produced += piece.length;
          controller.enqueue(piece);
        },
      }),
  };
  let progress = 0;
  let uploaded = 0; // bytes of the encrypted body; received bytes are counted on from here
  await sendFile(api, opened, file, {
    deliveryId: newDeliveryId(),
    ...(options.check !== undefined && { check: options.check }),
    path: "",
    onProgress: (report) => {
      if (report.uploaded === uploaded) return;
      progress++;
      uploaded = report.uploaded;
      sampleAt(uploaded);
    },
  });
  await samples;
  const finish = async (
    result: Omit<TransferResult, "requestId" | "removed">,
  ): Promise<TransferResult> => {
    await samples;
    if (options.remove === true)
      await deleteRequest(api, created.requestId, created.secret);
    return {
      ...result,
      requestId: created.requestId,
      removed: options.remove === true,
    };
  };

  const { files } = await listFiles(api, created.requestId, created.secret);
  const [sent] = files;
  if (!sent)
    return finish({ progress, listed: 0, received: 0, mismatchAt: -1 });
  const plaintext = (await downloadFile(api, sent, created.secret)).getReader();
  const check = new Pattern();
  let expected = new Uint8Array(0);
  let received = 0;
  for (;;) {
    const { done, value } = await plaintext.read();
    if (done) break;
    if (expected.length !== value.length)
      expected = new Uint8Array(value.length);
    check.fill(expected);
    for (let i = 0; i < value.length; i++) {
      if (value[i] !== expected[i])
        return finish({
          progress,
          listed: files.length,
          received,
          mismatchAt: received + i,
        });
    }
    received += value.length;
    sampleAt(uploaded + received);
    await samples;
  }
  return finish({ progress, listed: files.length, received, mismatchAt: -1 });
}

/** A presigned part upload, as sendFile makes it: what the page can read of the reply. */
async function probePut(url: string, size: number) {
  const response = await fetch(url, {
    method: "PUT",
    body: new Uint8Array(size),
  });
  return { status: response.status, etag: response.headers.get("etag") };
}

/** A ranged presigned download: what the page can read of the reply. */
async function probeRange(url: string, range: string) {
  const response = await fetch(url, { headers: { range } });
  const body = await response.arrayBuffer();
  return {
    status: response.status,
    contentRange: response.headers.get("content-range"),
    length: body.byteLength,
  };
}

Object.assign(window, { runTransfer, probePut, probeRange });

export interface TransferPage {
  runTransfer: typeof runTransfer;
  probePut: typeof probePut;
  probeRange: typeof probeRange;
}
