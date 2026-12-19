// L4: memory stays flat. 1 GiB is encrypted to a file on disk and decrypted back, as an upload and a
// download would, while the memory still held after a forced garbage collection is sampled.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createWriteStream, mkdtempSync, rmSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { after, test } from "node:test";
import { decryptBody, encryptBody } from "../src/body.ts";
import { openCard, sealCard } from "../src/card.ts";
import {
  newSecret,
  recipientOf,
  requesterKeys,
  senderKeys,
} from "../src/keys.ts";
import { randomBytes } from "./helpers.ts";

const SIZE = 1 << 30;
const SAMPLE_EVERY = 128 << 20;
const dir = mkdtempSync(join(tmpdir(), "large-"));
after(() => {
  rmSync(dir, { recursive: true, force: true });
});

// Seen failing on 2026-12-17 with decryptBody keeping every chunk: retained memory grew from 12.3
// to 1038.4 MiB; again on 2026-12-18 with the stored body read on demand and two collections per
// sample: from 11.6 to 1037.7 MiB.
test("1 GiB round trip at flat memory", async () => {
  const gc = (globalThis as { gc?: () => void }).gc;
  assert.ok(gc, "run with node --expose-gc");
  const retained: number[] = [];
  // Two collections: on a busy machine, buffers freed by one were sometimes still counted right after it
  // (up to 15 MiB), and were gone after a second (2026-12-18).
  const sample = () => {
    gc();
    gc();
    const { heapUsed, arrayBuffers } = process.memoryUsage();
    retained.push((heapUsed + arrayBuffers) / 2 ** 20);
  };

  const { identity, linkKey } = requesterKeys(newSecret());
  const recipient = await recipientOf(identity);
  const { uploadKey } = senderKeys(linkKey);

  const sent = createHash("sha256");
  let produced = 0;
  const source = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (produced >= SIZE) {
        controller.close();
        return;
      }
      const piece = randomBytes(Math.min(1 << 20, SIZE - produced));
      sent.update(piece);
      produced += piece.length;
      if (produced % SAMPLE_EVERY === 0) sample();
      controller.enqueue(piece);
    },
  });
  const path = join(dir, "body.age");
  const { ciphertext, header } = await encryptBody(source, recipient);
  await ciphertext.pipeTo(Writable.toWeb(createWriteStream(path)));

  // The fixture is the size asked for: every byte produced, and the file as long as the format says.
  assert.equal(produced, SIZE);
  const chunks = Math.ceil(SIZE / 65536);
  assert.equal(
    statSync(path).size,
    (await header).length + 16 + SIZE + 16 * chunks,
  );

  const card = await sealCard(
    { name: "big", path: "", type: "", size: SIZE },
    await header,
    uploadKey,
    recipient,
  );
  const info = await openCard(card, identity, uploadKey);
  // The stored body is read a piece at a time when the decrypter asks, as a download's body is. Node's
  // Readable.toWeb reads ahead of a slow reader: on a busy machine it held up to 73 MiB (CI, 2026-12-18),
  // which measured Node's adapter, not decryptBody.
  const file = await open(path);
  let at = 0;
  const stored = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const piece = new Uint8Array(65536);
      const { bytesRead } = await file.read(piece, 0, piece.length, at);
      at += bytesRead;
      if (bytesRead > 0) controller.enqueue(piece.subarray(0, bytesRead));
      else {
        await file.close();
        controller.close();
      }
    },
  });
  const received = createHash("sha256");
  let consumed = 0;
  await (
    await decryptBody(stored, identity, info)
  ).pipeTo(
    new WritableStream<Uint8Array>({
      write(chunk) {
        received.update(chunk);
        const before = consumed;
        consumed += chunk.length;
        if (
          Math.floor(consumed / SAMPLE_EVERY) >
          Math.floor(before / SAMPLE_EVERY)
        )
          sample();
      },
    }),
  );

  assert.equal(consumed, SIZE);
  assert.equal(received.digest("hex"), sent.digest("hex"));
  assert.ok(retained.length >= 14, `only ${String(retained.length)} samples`);
  const [low, high] = [Math.min(...retained), Math.max(...retained)];
  assert.ok(
    high - low < 32,
    `retained memory grew from ${low.toFixed(1)} to ${high.toFixed(1)} MiB`,
  );
  assert.ok(high < 64, `retained memory reached ${high.toFixed(1)} MiB`);
  console.log(
    `retained after GC, MiB: ${retained.map((m) => m.toFixed(1)).join(" ")}`,
  );
});
