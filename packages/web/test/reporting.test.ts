// The link someone reports: an inbox link is refused in the browser, and never sent.
//
// Seen failing on 2026-12-18: with the inbox-link check removed (an /o/ link was then refused only as
// "not a request link", and its secret never parsed: the test checks the exact refusal); and with
// another site's links accepted. On 2026-12-22, for a share's link: with its secret given as the key, and
// with a password's link read as one without.
import assert from "node:assert/strict";
import { test } from "node:test";
import { requesterKeys, toBase64url } from "@almondtransfer-lite/crypto";
import { fit, readReportedLink } from "../src/reporting.ts";

// Made from fixed bytes, so nobody mistakes them for real ones.
const origin = "https://almondtransfer.app";
const id = toBase64url(new Uint8Array(16).fill(1));
const key = toBase64url(new Uint8Array(32).fill(2));

test("a request link gives its id, and its key when it has one", () => {
  const full = readReportedLink(`  ${origin}/r/${id}#${key}\n`, origin);
  assert.ok("id" in full);
  assert.equal(full.id, id);
  assert.equal(full.key?.length, 32);
  const bare = readReportedLink(`almondtransfer.app/r/${id}`, origin);
  assert.deepEqual(bare, { id, key: undefined });
  // A damaged key still reports the request, without its name and message.
  assert.deepEqual(readReportedLink(`${origin}/r/${id}#abc`, origin), {
    id,
    key: undefined,
  });
});

test("a share's link gives its id and the key of its name and message, never its secret", () => {
  const full = readReportedLink(`${origin}/s/${id}#${key}`, origin);
  assert.ok("id" in full && full.key);
  assert.equal(full.id, id);
  assert.deepEqual(full.key, requesterKeys(new Uint8Array(32).fill(2)).linkKey);
  // With a password, or a damaged key, the report goes without its name and message.
  for (const fragment of [`#p.${key}`, "#abc", ""])
    assert.deepEqual(readReportedLink(`${origin}/s/${id}${fragment}`, origin), {
      id,
      key: undefined,
    });
});

test("an inbox link, another site's link, or something else is refused", () => {
  const inbox = readReportedLink(`${origin}/o/${id}#${key}`, origin);
  assert.ok("error" in inbox);
  assert.match(inbox.error, /^That is an inbox link/);
  for (const [text, start] of [
    [`https://example.com/r/${id}#${key}`, "That link isn't from this site."],
    [`http://almondtransfer.app/r/${id}`, "That link isn't from this site."],
    [`${origin}/how`, "That isn't a link to files or a request."],
    [`${origin}/r/${id}x`, "That isn't a link to files or a request."],
    [`${origin}/m/${id}`, "That isn't a link to files or a request."],
    [" ", "Paste the link you were sent."],
    ["https://", "That isn't a link."],
  ] as const) {
    const read = readReportedLink(text, origin);
    assert.ok("error" in read, text);
    assert.ok(read.error.startsWith(start), `${text}: ${read.error}`);
  }
});

test("fit cuts between characters, within the byte count", () => {
  assert.equal(fit("abc", 2), "ab");
  assert.equal(fit("éé", 3), "é"); // 2 bytes each
  assert.equal(fit("€€", 5), "€"); // 3 bytes each
  assert.equal(fit("😀😀", 7), "😀"); // 4 bytes each
  assert.equal(fit("a😀", 4), "a");
  const long = "Ünïcödé ".repeat(1000);
  const cut = fit(long, 4000);
  assert.ok(new TextEncoder().encode(cut).length <= 4000);
  assert.ok(new TextEncoder().encode(cut).length > 3990);
  assert.ok(long.startsWith(cut));
});
