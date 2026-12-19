// FORMAT.md sizes and limits that the server needs too. No library behind them, so the server can use
// them without bundling the encryption code.

/** The server refuses a sealed note over this many bytes (FORMAT.md section 3). */
export const SEALED_NOTE_MAX = 4096;

/** The server refuses a card over this many bytes (FORMAT.md section 4). */
export const CARD_MAX = 4096;

/**
 * The age header of a body with one mlkem768x25519 recipient, in bytes. FORMAT.md section 4 allows
 * exactly one such recipient, and every part of that header has a fixed length. The tests check this
 * number against real bodies.
 */
export const BODY_HEADER_LENGTH = 1627;

const NONCE_LENGTH = 16;
const CHUNK_LENGTH = 65536;
const TAG_LENGTH = 16; // Poly1305, RFC 8439

/**
 * The size of the body that encrypts a file of `size` bytes. age.md (C2SP, at fc7f312aff09),
 * "Payload": a 16-byte nonce, then chunks of 64 KiB, each sealed with ChaCha20-Poly1305; "the final
 * chunk MAY be shorter than 64 KiB but MUST NOT be empty unless the whole payload is empty".
 */
export function bodySize(size: number): number {
  if (!Number.isSafeInteger(size) || size < 0) throw new Error("bad size");
  const chunks = Math.max(1, Math.ceil(size / CHUNK_LENGTH));
  return BODY_HEADER_LENGTH + NONCE_LENGTH + size + TAG_LENGTH * chunks;
}
