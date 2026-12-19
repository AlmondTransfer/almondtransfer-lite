import assert from "node:assert/strict";
import { test } from "node:test";
import { fromBase64url, toBase64url } from "../src/bytes.ts";

const text = (s: string) => new TextEncoder().encode(s);

test("base64url: RFC 4648 section 10 vectors, without padding", () => {
  const cases: [string, string][] = [
    ["", ""],
    ["f", "Zg"],
    ["fo", "Zm8"],
    ["foo", "Zm9v"],
    ["foob", "Zm9vYg"],
    ["fooba", "Zm9vYmE"],
    ["foobar", "Zm9vYmFy"],
  ];
  for (const [plain, encoded] of cases) {
    assert.equal(toBase64url(text(plain)), encoded);
    assert.deepEqual(fromBase64url(encoded), text(plain));
  }
});

test("base64url: the two URL-safe characters (our own cases)", () => {
  assert.equal(toBase64url(new Uint8Array([0xfb, 0xff])), "-_8");
  assert.equal(toBase64url(new Uint8Array([0xff, 0xff, 0xbe])), "__--");
  assert.deepEqual(fromBase64url("__--"), new Uint8Array([0xff, 0xff, 0xbe]));
});

// @scure/base 2.5.1 refuses all of these itself, so removing only our re-encoding check changes nothing.
// Seen failing on 2026-12-17 with the decoder swapped for the lenient Uint8Array.fromBase64 and the
// re-encoding check removed: "Zg==" decoded to "f". With the lenient decoder and the check kept, it passed.
test("base64url: refuses padding, the standard alphabet, non-canonical text and wrong lengths", () => {
  assert.deepEqual(fromBase64url("Zg"), text("f")); // positive control
  for (const bad of ["Zg==", "+/8", "Zh", "Z", "Zm9v!"])
    assert.throws(() => fromBase64url(bad), bad);
  assert.throws(() => fromBase64url("Zm9v", 4), /expected 4 bytes/);
  assert.equal(fromBase64url("Zm9v", 3).length, 3);
});
