// The page half of tests/browser/large.spec.ts: a file encrypted and decrypted in a browser tab, as an
// upload and a download would, while the test samples memory (L4).
import { decryptBody, encryptBody } from "../../src/body.ts";
import { openCard, sealCard } from "../../src/card.ts";
import {
  newSecret,
  recipientOf,
  requesterKeys,
  senderKeys,
} from "../../src/keys.ts";
import { Pattern } from "./pattern.ts";

export interface Result {
  received: number;
  mismatchAt: number;
}

async function run(size: number, sampleEvery: number): Promise<Result> {
  const sample = (
    window as unknown as { sample: (at: number) => Promise<void> }
  ).sample;
  const { identity, linkKey } = requesterKeys(newSecret());
  const recipient = await recipientOf(identity);
  const { uploadKey } = senderKeys(linkKey);

  const produce = new Pattern();
  let produced = 0;
  const source = new ReadableStream<Uint8Array>({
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
  });
  const { ciphertext, header } = await encryptBody(source, recipient);

  // The card needs the body's header, which arrives with the first ciphertext: hold those pieces, then
  // replay them ahead of the rest, as a download of the stored body would deliver them.
  const reader = ciphertext.getReader();
  const held: Uint8Array[] = [];
  let headerBytes: Uint8Array | undefined;
  header.then(
    (bytes) => (headerBytes = bytes),
    () => undefined,
  );
  while (headerBytes === undefined) {
    const { done, value } = await reader.read();
    if (done) throw new Error("the ciphertext ended before its header");
    held.push(value);
  }
  const card = await sealCard(
    { name: "large.bin", path: "", type: "", size },
    headerBytes,
    uploadKey,
    recipient,
  );
  const info = await openCard(card, identity, uploadKey);
  const stored = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = held.shift();
      if (next) {
        controller.enqueue(next);
        return;
      }
      const { done, value } = await reader.read();
      if (done) controller.close();
      else controller.enqueue(value);
    },
  });

  const plaintext = (await decryptBody(stored, identity, info)).getReader();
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
        return { received: received + i, mismatchAt: received + i };
    }
    const before = received;
    received += value.length;
    if (Math.floor(received / sampleEvery) > Math.floor(before / sampleEvery))
      await sample(received);
  }
  return { received, mismatchAt: -1 };
}

(window as unknown as { runLarge: typeof run }).runLarge = run;
