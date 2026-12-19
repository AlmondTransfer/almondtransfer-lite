// Interoperability with the age command-line tool (pinned in scripts/fetch-age.ts), both ways.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { ageHeaderLength, decryptBody, encryptBody } from "../src/body.ts";
import { openCard, sealCard } from "../src/card.ts";
import {
  newSecret,
  recipientOf,
  requesterKeys,
  senderKeys,
} from "../src/keys.ts";
import { age, randomBytes, readAll, streamOf } from "./helpers.ts";

const { identity, linkKey } = requesterKeys(newSecret());
const recipient = await recipientOf(identity);
const { uploadKey } = senderKeys(linkKey);
const dir = mkdtempSync(join(tmpdir(), "age-interop-"));
const identityFile = join(dir, "identity.txt");
writeFileSync(identityFile, `${identity}\n`);
after(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("age-keygen derives the same public key from our identity", () => {
  const result = age("age-keygen", ["-y"], `${identity}\n`);
  assert.equal(result.status, 0);
  assert.equal(result.stdout.toString().trim(), recipient);
});

for (const size of [1, 65537, (1 << 20) + 3]) {
  test(`our ${String(size)}-byte body opens with the age tool`, async () => {
    const plaintext = randomBytes(size);
    const body = await readAll(
      (await encryptBody(streamOf(plaintext), recipient)).ciphertext,
    );
    const result = age("age", ["-d", "-i", identityFile], body);
    assert.equal(result.status, 0, result.stderr.toString());
    assert.deepEqual(new Uint8Array(result.stdout), plaintext);

    body[body.length - 1] = (body[body.length - 1] ?? 0) ^ 1;
    assert.notEqual(age("age", ["-d", "-i", identityFile], body).status, 0); // a control: the exit status can show a refusal
  });

  test(`a ${String(size)}-byte file from the age tool opens with our code`, async () => {
    const plaintext = randomBytes(size);
    const result = age("age", ["-r", recipient], plaintext);
    assert.equal(result.status, 0, result.stderr.toString());
    const body = new Uint8Array(result.stdout);
    const header = body.subarray(0, ageHeaderLength(body) ?? 0);
    const card = await sealCard(
      { name: "f", path: "", type: "", size },
      header,
      uploadKey,
      recipient,
    );
    const info = await openCard(card, identity, uploadKey);
    assert.deepEqual(
      await readAll(await decryptBody(streamOf(body), identity, info)),
      plaintext,
    );
  });
}
