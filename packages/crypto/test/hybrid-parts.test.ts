// Known-answer tests for the two halves of the hybrid, in the exact copies typage's mlkem768x25519
// recipient runs: ML-KEM-768 against NIST's ACVP vectors (vectors/mlkem768.json, made by
// vectors/extract-acvp.py) and X25519 against RFC 7748 (vectors/rfc.json, made by vectors/extract-rfc.py).
import assert from "node:assert/strict";
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { x25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { hex } from "@scure/base";
import { concat } from "../src/bytes.ts";

const json = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`vectors/${name}`, import.meta.url), "utf8"));
const h = (bytes: Uint8Array) => hex.encode(sha256(bytes));

test("these are the copies typage's hybrid recipient uses", () => {
  const here = (specifier: string) =>
    realpathSync(fileURLToPath(import.meta.resolve(specifier)));
  const from = (parent: string, specifier: string) =>
    realpathSync(createRequire(parent).resolve(specifier));
  const hybrid = from(here("age-encryption"), "@noble/post-quantum/hybrid.js");
  assert.equal(
    here("@noble/post-quantum/ml-kem.js"),
    from(hybrid, "./ml-kem.js"),
  );
  assert.equal(
    here("@noble/curves/ed25519.js"),
    from(hybrid, "@noble/curves/ed25519.js"),
  );
});

describe("X25519, RFC 7748", () => {
  const cases = (
    json("rfc.json") as { x25519: Record<string, string | number>[] }
  ).x25519;
  const bytes = (c: Record<string, string | number>, key: string) =>
    hex.decode(String(c[key]));

  test("the fixture holds five vectors (positive control)", () => {
    assert.equal(cases.length, 5);
  });

  for (const c of cases) {
    test(String(c["ref"]), () => {
      if (c["scalar"] !== undefined) {
        assert.equal(
          hex.encode(x25519.scalarMult(bytes(c, "scalar"), bytes(c, "u"))),
          c["out"],
        );
      } else if (c["iterations"] !== undefined) {
        let k: Uint8Array = hex.decode("09" + "00".repeat(31));
        let u = k;
        for (let i = 0; i < Number(c["iterations"]); i++)
          [k, u] = [x25519.scalarMult(k, u), k];
        assert.equal(hex.encode(k), c["out"]);
      } else {
        assert.equal(hex.encode(x25519.getPublicKey(bytes(c, "a"))), c["A"]);
        assert.equal(hex.encode(x25519.getPublicKey(bytes(c, "b"))), c["B"]);
        assert.equal(
          hex.encode(x25519.getSharedSecret(bytes(c, "a"), bytes(c, "B"))),
          c["K"],
        );
        assert.equal(
          hex.encode(x25519.getSharedSecret(bytes(c, "b"), bytes(c, "A"))),
          c["K"],
        );
      }
    });
  }
});

describe("ML-KEM-768, NIST ACVP", () => {
  interface Vectors {
    keyGen: {
      tcId: number;
      d: string;
      z: string;
      ekSha256: string;
      dkSha256: string;
    }[];
    encapsulation: {
      tcId: number;
      ek: string;
      m: string;
      cSha256: string;
      k: string;
    }[];
    decapsulation: {
      tcId: number;
      dk: string;
      c: string;
      k: string;
      reason: string;
    }[];
    encapsulationKeyCheck: {
      tcId: number;
      ek: string;
      valid: boolean;
      reason: string;
    }[];
  }
  const v = json("mlkem768.json") as Vectors;

  test("the fixture holds every ML-KEM-768 group, with both outcomes of each check (positive control)", () => {
    assert.deepEqual(
      [
        v.keyGen.length,
        v.encapsulation.length,
        v.decapsulation.length,
        v.encapsulationKeyCheck.length,
      ],
      [25, 25, 10, 10],
    );
    assert.deepEqual(
      new Set(v.decapsulation.map((c) => c.reason)),
      new Set(["valid decapsulation", "modified ciphertext"]),
    );
    assert.deepEqual(
      new Set(v.encapsulationKeyCheck.map((c) => c.valid)),
      new Set([true, false]),
    );
  });

  test("key generation from d and z", () => {
    for (const c of v.keyGen) {
      const { publicKey, secretKey } = ml_kem768.keygen(
        concat(hex.decode(c.d), hex.decode(c.z)),
      );
      assert.equal(h(publicKey), c.ekSha256, `tcId ${String(c.tcId)}`);
      assert.equal(h(secretKey), c.dkSha256, `tcId ${String(c.tcId)}`);
    }
  });

  test("encapsulation with a given message", () => {
    for (const c of v.encapsulation) {
      const { cipherText, sharedSecret } = ml_kem768.encapsulate(
        hex.decode(c.ek),
        hex.decode(c.m),
      );
      assert.equal(h(cipherText), c.cSha256, `tcId ${String(c.tcId)}`);
      assert.equal(hex.encode(sharedSecret), c.k, `tcId ${String(c.tcId)}`);
    }
  });

  test("decapsulation, including implicit rejection of modified ciphertexts", () => {
    for (const c of v.decapsulation) {
      assert.equal(
        hex.encode(ml_kem768.decapsulate(hex.decode(c.c), hex.decode(c.dk))),
        c.k,
        `tcId ${String(c.tcId)}`,
      );
    }
  });

  // Seen failing on 2026-12-17 against @noble/post-quantum 0.5.4, whose check cannot fail (DECISIONS D23):
  // all five invalid keys were accepted. It passes with 0.6.1.
  test("the encapsulation key check refuses keys with values too large", () => {
    for (const c of v.encapsulationKeyCheck) {
      const encapsulate = () =>
        ml_kem768.encapsulate(hex.decode(c.ek), new Uint8Array(32));
      if (c.valid) assert.doesNotThrow(encapsulate, `tcId ${String(c.tcId)}`);
      else assert.throws(encapsulate, /modulus/, `tcId ${String(c.tcId)}`);
    }
  });
});
