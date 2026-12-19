// FORMAT.md §1a: the password root, and suggested passwords.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { argon2id } from "@noble/hashes/argon2.js";
import { hex } from "@scure/base";
import { ARGON2ID, passwordRoot, requesterKeys } from "../src/keys.ts";
import {
  PASSWORD_MIN,
  PASSWORD_SETS,
  passwordBits,
  passwordLength,
  suggestPassword,
  type PasswordSet,
} from "../src/password.ts";

// RFC 9106 §5.3, the Argon2id test vector: password 32 × 0x01, salt 16 × 0x02, secret 8 × 0x03,
// associated data 12 × 0x04, 32 KiB, 3 passes, 4 lanes, a 32-byte tag.
test("Argon2id: RFC 9106 §5.3", () => {
  const tag = argon2id(new Uint8Array(32).fill(1), new Uint8Array(16).fill(2), {
    t: 3,
    m: 32,
    p: 4,
    dkLen: 32,
    key: new Uint8Array(8).fill(3),
    personalization: new Uint8Array(12).fill(4),
  });
  assert.equal(
    hex.encode(tag),
    "0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659",
  );
});

test("the costs are RFC 9106 §4's second recommended option", () => {
  assert.deepEqual(ARGON2ID, { t: 3, p: 4, m: 65536, dkLen: 32 });
});

interface Case {
  secret: string;
  password: string;
  root: string;
  ownerToken: string;
  linkKey: string;
}
const { cases } = JSON.parse(
  readFileSync(new URL("vectors/password.json", import.meta.url), "utf8"),
) as { cases: Case[] };

// Cross-checked against node:crypto (vectors/password.ts), never called "verified".
test("the password root and its keys match an independent implementation", async () => {
  assert.equal(cases.length, 6);
  for (const one of cases) {
    const root = await passwordRoot(hex.decode(one.secret), one.password);
    assert.equal(hex.encode(root), one.root, one.password);
    const keys = requesterKeys(root);
    assert.equal(hex.encode(keys.ownerToken), one.ownerToken);
    assert.equal(hex.encode(keys.linkKey), one.linkKey);
  }
});

// Seen failing on 2026-12-18 with the password left out of the root (ikm = the secret twice): the link
// alone then gave the same keys.
test("without its password, or with another, the link gives other keys", async () => {
  const [one] = cases;
  assert.ok(one);
  const secret = hex.decode(one.secret);
  const right = requesterKeys(await passwordRoot(secret, one.password));
  assert.equal(hex.encode(right.ownerToken), one.ownerToken); // positive control
  for (const keys of [
    requesterKeys(secret),
    requesterKeys(await passwordRoot(secret, `${one.password} `)),
    requesterKeys(await passwordRoot(secret, one.password.toUpperCase())),
  ]) {
    assert.notEqual(hex.encode(keys.ownerToken), one.ownerToken);
    assert.notEqual(keys.identity, right.identity);
  }
});

test("a password typed in another Unicode form gives the same root", async () => {
  const secret = new Uint8Array(32).fill(7);
  const composed = "Mot de passe très sûr";
  const decomposed = composed.normalize("NFD");
  assert.notEqual(composed, decomposed); // the two forms differ as strings
  assert.deepEqual(
    await passwordRoot(secret, decomposed),
    await passwordRoot(secret, composed),
  );
  assert.equal(passwordLength(decomposed), passwordLength(composed));
});

test("a password root needs a 32-byte secret and a password", async () => {
  await assert.rejects(
    passwordRoot(new Uint8Array(31), "long enough password"),
  );
  await assert.rejects(passwordRoot(new Uint8Array(32), ""));
});

const ALL: PasswordSet[] = ["upper", "lower", "digits", "symbols"];
const alphabet = Object.values(PASSWORD_SETS).join("");

test("suggested passwords: the length and the kinds of character asked for", () => {
  for (const length of [PASSWORD_MIN, 20, 64]) {
    assert.equal(suggestPassword(length, ALL).length, length);
  }
  for (const set of ALL) {
    const password = suggestPassword(64, [set]);
    for (const character of password)
      assert.ok(PASSWORD_SETS[set].includes(character), `${set}: ${character}`);
  }
  assert.throws(() => suggestPassword(PASSWORD_MIN - 1, ALL));
  assert.throws(() => suggestPassword(65, ALL));
  assert.throws(() => suggestPassword(20, []));
  assert.equal(passwordBits(20, ["digits"]), 60);
  assert.ok(passwordBits(20, ALL) > 120);
});

// Seen failing on 2026-12-18 with "0" added to the digits.
test("suggested passwords leave out characters that look alike", () => {
  const seen = new Set(
    Array.from({ length: 200 }, () => suggestPassword(64, ALL)).join(""),
  );
  assert.equal(seen.size, alphabet.length); // positive control: every character came up
  for (const lookalike of "IOl01") assert.ok(!seen.has(lookalike), lookalike);
});

// Seen failing on 2026-12-18 with every byte used (no rejection): the first 46 characters then came up
// about a third more often than the rest.
test("every character of a suggested password is equally likely", () => {
  const counts = new Map<string, number>();
  for (let i = 0; i < 2500; i++)
    for (const character of suggestPassword(64, ALL))
      counts.set(character, (counts.get(character) ?? 0) + 1);
  const expected = (2500 * 64) / alphabet.length;
  for (const [character, count] of counts)
    assert.ok(
      Math.abs(count - expected) / expected < 0.1,
      `${character}: ${String(count)}, expected about ${String(Math.round(expected))}`,
    );
  assert.equal(counts.size, alphabet.length);
});
