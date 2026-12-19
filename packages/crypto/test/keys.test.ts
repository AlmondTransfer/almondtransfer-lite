// The FORMAT.md section 1-2 derivations, cross-checked against an independent implementation:
// vectors/derivations.json, made by vectors/derivations.py (Python standard library) and age-keygen.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { hex } from "@scure/base";
import { encryptBody } from "../src/body.ts";
import { sealCard } from "../src/card.ts";
import { sealNote } from "../src/note.ts";
import {
  assertHybridRecipient,
  derive,
  newSecret,
  recipientOf,
  requesterKeys,
  senderKeys,
} from "../src/keys.ts";

interface Case {
  secret: string;
  identity: string;
  identityString: string;
  recipient: string;
  ownerToken: string;
  linkKey: string;
  noteKey: string;
  uploadKey: string;
}
const { cases } = JSON.parse(
  readFileSync(new URL("vectors/derivations.json", import.meta.url), "utf8"),
) as {
  cases: Case[];
};

test("the cross-check fixture holds three cases (positive control)", () => {
  assert.equal(cases.length, 3);
});

for (const c of cases) {
  test(`derivations match the independent implementation for secret ${c.secret.slice(0, 8)}…`, async () => {
    const keys = requesterKeys(hex.decode(c.secret));
    assert.equal(keys.identity, c.identityString);
    assert.equal(hex.encode(keys.ownerToken), c.ownerToken);
    assert.equal(hex.encode(keys.linkKey), c.linkKey);
    const sender = senderKeys(keys.linkKey);
    assert.equal(hex.encode(sender.noteKey), c.noteKey);
    assert.equal(hex.encode(sender.uploadKey), c.uploadKey);
    assert.equal(await recipientOf(keys.identity), c.recipient);
  });
}

// Seen failing on 2026-12-17 with derive's length check removed.
test("derive refuses an input that is not 32 bytes", () => {
  assert.equal(derive(new Uint8Array(32), "x").length, 32); // positive control
  assert.throws(() => derive(new Uint8Array(31), "x"), /32 bytes/);
  assert.throws(() => derive(new Uint8Array(33), "x"), /32 bytes/);
});

// Seen failing on 2026-12-17 with newSecret returning zeros.
test("each new secret is 32 fresh random bytes", () => {
  const [a, b] = [newSecret(), newSecret()];
  assert.equal(a.length, 32);
  assert.notDeepEqual(a, b);
});

// Seen failing on 2026-12-17 with assertHybridRecipient's check removed.
test("only hybrid post-quantum recipients are accepted", async () => {
  const recipient = await recipientOf(requesterKeys(newSecret()).identity);
  const x25519 =
    "age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p";
  const key = new Uint8Array(32);
  assert.doesNotThrow(() => {
    assertHybridRecipient(recipient);
  }); // positive control
  assert.throws(() => {
    assertHybridRecipient(x25519);
  }, /hybrid/);
  assert.throws(
    () => sealNote({ name: "", message: "" }, key, x25519),
    /hybrid/,
  );
  await assert.rejects(
    sealCard({ name: "", path: "", type: "", size: 0 }, key, key, x25519),
    /hybrid/,
  );
  await assert.rejects(encryptBody(new ReadableStream(), x25519), /hybrid/);
});
