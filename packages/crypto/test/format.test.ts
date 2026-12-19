// format.ts: the body size the server expects, checked against bodies the real library makes, and the
// age CLI's bodies too, so the formula is not checked only against itself.
import assert from "node:assert/strict";
import { test } from "node:test";
import { encryptBody } from "../src/body.ts";
import { BODY_HEADER_LENGTH, bodySize } from "../src/format.ts";
import { newSecret, recipientOf, requesterKeys } from "../src/keys.ts";
import { age, randomBytes, readAll, streamOf } from "./helpers.ts";

const recipient = await recipientOf(requesterKeys(newSecret()).identity);
const sizes = [0, 1, 65535, 65536, 65537, 2 * 65536, 2 * 65536 + 100, 1048579];

// Seen failing on 2026-12-17, with the age CLI test too, with a final chunk always added: size
// 65536 came out 16 bytes short of the real body.
test("bodySize matches the bodies typage makes", async () => {
  for (const size of sizes) {
    const { ciphertext, header } = await encryptBody(
      streamOf(randomBytes(size), 7000),
      recipient,
    );
    const body = await readAll(ciphertext);
    assert.equal(body.length, bodySize(size), `size ${String(size)}`);
    assert.equal((await header).length, BODY_HEADER_LENGTH);
  }
});

test("bodySize matches the bodies the age CLI makes", () => {
  for (const size of sizes) {
    const result = age("age", ["-r", recipient], randomBytes(size));
    assert.equal(result.status, 0, result.stderr.toString());
    assert.equal(result.stdout.length, bodySize(size), `size ${String(size)}`);
  }
});

// Seen failing on 2026-12-17 with the check removed.
test("bodySize refuses what is not a size", () => {
  for (const size of [-1, 1.5, Number.NaN, 2 ** 53]) {
    assert.throws(() => bodySize(size), /bad size/);
  }
  assert.equal(bodySize(0), BODY_HEADER_LENGTH + 16 + 16); // positive control
});
