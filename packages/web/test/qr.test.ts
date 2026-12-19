// The QR encoder against another implementation (vectors/qr.json, made by node-qrcode 1.5.4): every
// version, every mask, full and nearly empty, and links like the app's. A known-answer test: a
// round trip through our own decoder would pass on two matching bugs.
//
// Seen failing on 2026-12-18: with one error correction block count wrong (version 13); with the
// format bits' second copy shifted by one; with the pad bytes swapped; and with the 16-bit length
// field starting at version 11 instead of 10.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { encodeQr, type Qr } from "../src/qr.ts";

interface Vectors {
  made_with: string;
  capacities: number[];
  smallest: { length: number; version: number }[];
  vectors: {
    data: string;
    version: number;
    mask: number;
    size: number;
    modules: string;
  }[];
}
const vectors = JSON.parse(
  readFileSync(new URL("vectors/qr.json", import.meta.url), "utf8"),
) as Vectors;

const hashOf = (qr: Qr) =>
  createHash("sha256").update(qr.modules.join("")).digest("hex");

/** The same bytes as vectors/qr.js makes. */
function bytes(seed: number, length: number): Uint8Array {
  let x = seed;
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

test("each vector's modules match, for every version and mask", () => {
  assert.equal(vectors.made_with, "node-qrcode 1.5.4");
  assert.equal(vectors.vectors.length, 104);
  const versions = new Set<number>();
  const masks = new Set<number>();
  for (const vector of vectors.vectors) {
    const qr = encodeQr(Buffer.from(vector.data, "hex"), {
      version: vector.version,
      mask: vector.mask,
    });
    const what = `version ${String(vector.version)}, mask ${String(vector.mask)}, ${String(vector.data.length / 2)} bytes`;
    assert.equal(qr.size, vector.size, what);
    assert.equal(hashOf(qr), vector.modules, what);
    versions.add(vector.version);
    masks.add(vector.mask);
  }
  assert.equal(versions.size, 40);
  assert.equal(masks.size, 8);
});

test("each version holds as many bytes as the other implementation, and not one more", () => {
  vectors.capacities.forEach((most, index) => {
    const version = index + 1;
    assert.equal(encodeQr(bytes(1, most), { version }).version, version);
    assert.throws(
      () => encodeQr(bytes(1, most + 1), { version }),
      RangeError,
      `version ${String(version)}`,
    );
  });
  assert.throws(() => encodeQr(bytes(1, 2332)), RangeError);
});

test("without a version, the smallest that holds the bytes", () => {
  for (const { length, version } of vectors.smallest)
    assert.equal(encodeQr(bytes(7, length)).version, version, String(length));
});

test("without a mask, one of the eight, drawn as that mask draws it", () => {
  const link = new TextEncoder().encode(
    `https://almondtransfer.app/r/${"A".repeat(22)}#${"B".repeat(43)}`,
  );
  const chosen = encodeQr(link);
  assert.ok(chosen.mask >= 0 && chosen.mask < 8);
  assert.deepEqual(
    chosen.modules,
    encodeQr(link, { version: chosen.version, mask: chosen.mask }).modules,
  );
});
