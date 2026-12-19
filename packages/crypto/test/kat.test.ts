// Known-answer tests: the primitives, as this package calls them, against the RFC vectors in
// vectors/rfc.json (extracted from the RFC text by vectors/extract-rfc.py).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { extract, hkdf } from "@noble/hashes/hkdf.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { hex } from "@scure/base";

interface Vectors {
  hkdfSha256: {
    ref: string;
    ikm: string;
    salt: string;
    info: string;
    L: number;
    prk: string;
    okm: string;
  }[];
  hmacSha256: { ref: string; key: string; data: string; mac: string }[];
  sha256: { ref: string; text: string; repeat: number; digest: string }[];
  chacha20poly1305: {
    ref: string;
    key: string;
    nonce: string;
    aad: string;
    plaintext: string;
    ciphertext: string;
    tag: string;
  }[];
}
const vectors = JSON.parse(
  readFileSync(new URL("vectors/rfc.json", import.meta.url), "utf8"),
) as Vectors;

test("the fixture holds every vector (positive control)", () => {
  assert.equal(vectors.hkdfSha256.length, 3);
  assert.equal(vectors.hmacSha256.length, 7);
  assert.equal(vectors.sha256.length, 4);
  assert.equal(vectors.chacha20poly1305.length, 2);
});

describe("HKDF-SHA-256", () => {
  for (const v of vectors.hkdfSha256) {
    test(v.ref, () => {
      const [ikm, salt, info] = [
        hex.decode(v.ikm),
        hex.decode(v.salt),
        hex.decode(v.info),
      ];
      assert.equal(hex.encode(extract(sha256, ikm, salt)), v.prk);
      assert.equal(hex.encode(hkdf(sha256, ikm, salt, info, v.L)), v.okm);
    });
  }
});

describe("HMAC-SHA-256", () => {
  for (const v of vectors.hmacSha256) {
    test(v.ref, () => {
      const mac = hex.encode(
        hmac(sha256, hex.decode(v.key), hex.decode(v.data)),
      );
      assert.equal(mac.slice(0, v.mac.length), v.mac); // RFC 4231 4.6 gives only the first 128 bits
    });
  }
});

describe("SHA-256", () => {
  for (const v of vectors.sha256) {
    test(v.ref, () => {
      const h = sha256.create();
      const chunk = new TextEncoder().encode(v.text);
      for (let i = 0; i < v.repeat; i++) h.update(chunk);
      assert.equal(hex.encode(h.digest()), v.digest);
    });
  }
});

describe("ChaCha20-Poly1305", () => {
  for (const v of vectors.chacha20poly1305) {
    test(v.ref, () => {
      const cipher = () =>
        chacha20poly1305(
          hex.decode(v.key),
          hex.decode(v.nonce),
          hex.decode(v.aad),
        );
      const sealed = hex.decode(v.ciphertext + v.tag);
      assert.equal(
        hex.encode(cipher().encrypt(hex.decode(v.plaintext))),
        v.ciphertext + v.tag,
      );
      assert.equal(hex.encode(cipher().decrypt(sealed)), v.plaintext);
      sealed[0] = (sealed[0] ?? 0) ^ 1;
      // Seen failing on 2026-12-17 with the Poly1305 tag check disabled in @noble/ciphers.
      assert.throws(() => cipher().decrypt(sealed), /invalid tag/);
    });
  }
});
