// FORMAT.md section 3: the request card. Each refusal is paired with an untampered note opening.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { concat, utf8 } from "../src/bytes.ts";
import {
  newSecret,
  recipientOf,
  requesterKeys,
  senderKeys,
} from "../src/keys.ts";
import { openNote, sealNote } from "../src/note.ts";

async function request() {
  const { identity, linkKey } = requesterKeys(newSecret());
  return {
    recipient: await recipientOf(identity),
    noteKey: senderKeys(linkKey).noteKey,
  };
}
const note = {
  name: "Q4 receipts — Zoë",
  message: "Please send the PDFs. Merci ✓",
};

/** Seals any JSON text the way FORMAT.md says, as a sender who skips sealNote could. */
function handSeal(
  json: string,
  noteKey: Uint8Array,
  recipient: string,
): Uint8Array {
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const aad = concat(
    utf8("almondtransfer.app/v1 note"),
    new Uint8Array([0]),
    utf8(recipient),
  );
  return concat(
    new Uint8Array([1]),
    nonce,
    chacha20poly1305(noteKey, nonce, aad).encrypt(utf8(json)),
  );
}

test("a sealed note opens to the same name and message", async () => {
  const { recipient, noteKey } = await request();
  assert.deepEqual(
    openNote(sealNote(note, noteKey, recipient), noteKey, recipient),
    note,
  );
  const empty = { name: "", message: "" };
  assert.deepEqual(
    openNote(sealNote(empty, noteKey, recipient), noteKey, recipient),
    empty,
  );
});

test("the note format matches FORMAT.md: a note sealed by hand opens", async () => {
  const { recipient, noteKey } = await request();
  assert.deepEqual(
    openNote(
      handSeal(JSON.stringify(note), noteKey, recipient),
      noteKey,
      recipient,
    ),
    note,
  );
});

// Seen failing on 2026-12-17 with sealNote's nonce fixed at zero.
test("two seals of the same note differ: each has a fresh nonce", async () => {
  const { recipient, noteKey } = await request();
  const [a, b] = [
    sealNote(note, noteKey, recipient),
    sealNote(note, noteKey, recipient),
  ];
  assert.notDeepEqual(a.subarray(1, 13), b.subarray(1, 13));
});

// Seen failing on 2026-12-17 with the recipient left out of the associated data: the note opened
// under another recipient. Also with the Poly1305 tag check disabled in @noble/ciphers.
test("C4: a substituted recipient is detected", async () => {
  const { recipient, noteKey } = await request();
  const other = await request();
  const sealed = sealNote(note, noteKey, recipient);
  assert.deepEqual(openNote(sealed, noteKey, recipient), note); // positive control
  assert.throws(
    () => openNote(sealed, noteKey, other.recipient),
    /invalid tag/,
  );
});

// Seen failing on 2026-12-17 with sealNote and openNote using a fixed key in place of the note key.
test("another request link's key cannot open the note", async () => {
  const { recipient, noteKey } = await request();
  const other = await request();
  assert.throws(
    () =>
      openNote(sealNote(note, noteKey, recipient), other.noteKey, recipient),
    /invalid tag/,
  );
});

// Seen failing on 2026-12-17 with the version check removed: the altered version byte was accepted
// (the version is not in the associated data). Also with the Poly1305 tag check disabled.
test("any altered byte is refused: version, nonce, ciphertext, tag", async () => {
  const { recipient, noteKey } = await request();
  const sealed = sealNote(note, noteKey, recipient);
  assert.deepEqual(openNote(sealed, noteKey, recipient), note); // positive control
  for (const at of [0, 1, 12, 13, 20, sealed.length - 1]) {
    const altered = sealed.slice();
    altered[at] = (altered[at] ?? 0) ^ 1;
    assert.throws(
      () => openNote(altered, noteKey, recipient),
      at === 0 ? /unknown version/ : /invalid tag/,
    );
  }
});

// Seen failing on 2026-12-17 with sealNote's length check removed.
test("sealNote refuses a name or message over the limits", async () => {
  const { recipient, noteKey } = await request();
  assert.ok(
    sealNote(
      { name: "x".repeat(200), message: "x".repeat(2000) },
      noteKey,
      recipient,
    ),
  ); // at the limits
  assert.throws(
    () => sealNote({ name: "x".repeat(201), message: "" }, noteKey, recipient),
    /too long/,
  );
  assert.throws(
    () => sealNote({ name: "", message: "x".repeat(2001) }, noteKey, recipient),
    /too long/,
  );
});

// Seen failing on 2026-12-17 with openNote's length check removed: decryption ran and failed on the tag.
test("a sealed note of the wrong length is refused before decryption", async () => {
  const { recipient, noteKey } = await request();
  for (const length of [28, 4097]) {
    assert.throws(
      () => openNote(new Uint8Array(length).fill(1), noteKey, recipient),
      /bad length/,
    );
  }
});

// Seen failing on 2026-12-17 with the field check removed from jsonObject (the extra field was
// accepted), and with openNote's name and message limits raised (the 201-byte name was accepted).
test("a note that breaks the rules is refused even when correctly sealed", async () => {
  const { recipient, noteKey } = await request();
  const open = (json: string) =>
    openNote(handSeal(json, noteKey, recipient), noteKey, recipient);
  assert.deepEqual(open('{"name":"a","message":"b"}'), {
    name: "a",
    message: "b",
  }); // positive control
  const cases: [string, RegExp][] = [
    ['{"name":"a","message":"b","x":1}', /unexpected JSON fields/],
    ['{"name":"a"}', /unexpected JSON fields/],
    ['{"name":1,"message":"b"}', /bad field: name/],
    ["[]", /expected a JSON object/],
    [JSON.stringify({ name: "x".repeat(201), message: "" }), /bad field: name/],
    [
      JSON.stringify({ name: "", message: "x".repeat(2001) }),
      /bad field: message/,
    ],
  ];
  for (const [json, error] of cases)
    assert.throws(() => open(json), error, json.slice(0, 40));
});
