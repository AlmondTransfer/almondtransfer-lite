// FORMAT.md section 4: each file's body, a plain age file to the request's recipient.
import { sha256 } from "@noble/hashes/sha2.js";
import { Decrypter, Encrypter } from "age-encryption";
import { concat, equal, utf8 } from "./bytes.ts";
import type { Card } from "./card.ts";
import { assertHybridRecipient } from "./keys.ts";

const HEADER_MAX = 4096;
const HEADER_END = utf8("\n--- "); // age.md, ABNF rule `end`: "--- " 43base64char LF
const MAC_LENGTH = 43;

/** The length of the age header at the start of `bytes`, or undefined if it has not ended yet. */
export function ageHeaderLength(bytes: Uint8Array): number | undefined {
  const at = indexOf(bytes, HEADER_END);
  if (at === -1) {
    if (bytes.length >= HEADER_MAX) throw new Error("age header too long");
    return undefined;
  }
  const length = at + HEADER_END.length + MAC_LENGTH + 1;
  if (length > HEADER_MAX) throw new Error("age header too long");
  if (bytes.length < length) return undefined;
  if (bytes[length - 1] !== 0x0a) throw new Error("malformed age header");
  return length;
}

export interface EncryptedBody {
  ciphertext: ReadableStream<Uint8Array>;
  /** The body's age header, once it has passed through `ciphertext`. For the card. */
  header: Promise<Uint8Array>;
}

export async function encryptBody(
  plaintext: ReadableStream<Uint8Array>,
  recipient: string,
): Promise<EncryptedBody> {
  assertHybridRecipient(recipient);
  const encrypter = new Encrypter();
  encrypter.addRecipient(recipient);
  const ciphertext = await encrypter.encrypt(plaintext);

  let resolveHeader: (header: Uint8Array) => void = () => undefined;
  let rejectHeader: (reason: Error) => void = () => undefined;
  const header = new Promise<Uint8Array>((resolve, reject) => {
    resolveHeader = resolve;
    rejectHeader = reject;
  });
  header.catch(() => undefined); // observed by whoever awaits it
  let seen: Uint8Array | undefined = new Uint8Array(0);
  const capture = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (seen) {
        seen = concat(seen, chunk);
        const length = ageHeaderLength(seen);
        if (length !== undefined) {
          resolveHeader(seen.slice(0, length));
          seen = undefined;
        }
      }
      controller.enqueue(chunk);
    },
    flush() {
      if (seen) rejectHeader(new Error("the file ended inside its header"));
    },
  });
  return { ciphertext: ciphertext.pipeThrough(capture), header };
}

/**
 * Decrypts a body after checking that it is the one its card names, and that its size matches.
 * The output errors on any failure, possibly after some bytes: whoever consumes it must discard
 * everything written when it errors.
 */
export async function decryptBody(
  ciphertext: ReadableStream<Uint8Array>,
  identity: string,
  card: Card,
): Promise<ReadableStream<Uint8Array>> {
  const reader = ciphertext.getReader();
  try {
    let buffered: Uint8Array = new Uint8Array(0);
    let headerLength: number | undefined;
    while ((headerLength = ageHeaderLength(buffered)) === undefined) {
      const { done, value } = await reader.read();
      if (done) throw new Error("the file ended inside its header");
      buffered = concat(buffered, value);
    }
    if (!equal(sha256(buffered.subarray(0, headerLength)), card.header))
      throw new Error("this file is not the one its card names");
    const decrypter = new Decrypter();
    decrypter.addIdentity(identity);
    const plaintext = await decrypter.decrypt(prepend(buffered, reader));
    return plaintext.pipeThrough(expectLength(card.size));
  } catch (error) {
    // Refused before any of it is read: the rest is not downloaded.
    await reader.cancel().catch(() => undefined);
    throw error;
  }
}

function prepend(
  first: Uint8Array,
  reader: ReadableStreamDefaultReader<Uint8Array>,
): ReadableStream<Uint8Array> {
  let pending: Uint8Array | undefined = first;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (pending) {
        controller.enqueue(pending);
        pending = undefined;
        return;
      }
      const { done, value } = await reader.read();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}

function expectLength(
  expected: number,
): TransformStream<Uint8Array, Uint8Array> {
  let seen = 0;
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      seen += chunk.length;
      if (seen > expected)
        throw new Error("the file is longer than its card says");
      controller.enqueue(chunk);
    },
    flush() {
      if (seen !== expected)
        throw new Error("the file is shorter than its card says");
    },
  });
}

function indexOf(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++)
      if (haystack[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}
