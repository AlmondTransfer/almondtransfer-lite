// FORMAT.md section 4: file bodies and cards, and the attacks of CRYPTO.md and FORMAT.md section 7.
// Every refusal is paired with the untampered file opening (positive control).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { Decrypter, Encrypter } from "age-encryption";
import { ageHeaderLength, decryptBody, encryptBody } from "../src/body.ts";
import { openCard, sealCard } from "../src/card.ts";
import { concat, toBase64url, utf8 } from "../src/bytes.ts";
import {
  newSecret,
  recipientOf,
  requesterKeys,
  senderKeys,
} from "../src/keys.ts";
import { randomBytes, readAll, streamOf } from "./helpers.ts";

const CHUNK = 65536 + 16; // one encrypted age payload chunk

async function newRequest() {
  const { identity, linkKey } = requesterKeys(newSecret());
  return {
    identity,
    recipient: await recipientOf(identity),
    uploadKey: senderKeys(linkKey).uploadKey,
  };
}
const request = await newRequest();
const stranger = await newRequest();

async function send(
  plaintext: Uint8Array,
  options: { uploadKey?: Uint8Array; size?: number } = {},
) {
  const { ciphertext, header } = await encryptBody(
    streamOf(plaintext),
    request.recipient,
  );
  const body = await readAll(ciphertext);
  const info = {
    name: "receipt.pdf",
    path: "Tax/2025",
    type: "application/pdf",
    size: options.size ?? plaintext.length,
  };
  const card = await sealCard(
    info,
    await header,
    options.uploadKey ?? request.uploadKey,
    request.recipient,
  );
  return { body, card, header: await header };
}

async function receive(
  body: Uint8Array,
  card: Uint8Array,
  pieceSize?: number,
): Promise<Uint8Array> {
  const info = await openCard(card, request.identity, request.uploadKey);
  return readAll(
    await decryptBody(streamOf(body, pieceSize), request.identity, info),
  );
}

/** Splits a body into its header, payload nonce and encrypted chunks. */
function split(body: Uint8Array, headerLength: number) {
  const chunks: Uint8Array[] = [];
  for (let at = headerLength + 16; at < body.length; at += CHUNK)
    chunks.push(body.slice(at, at + CHUNK));
  return {
    header: body.slice(0, headerLength),
    nonce: body.slice(headerLength, headerLength + 16),
    chunks,
  };
}

describe("round trips", () => {
  for (const size of [
    0,
    1,
    65535,
    65536,
    65537,
    2 * 65536 + 100,
    (1 << 20) + 3,
  ]) {
    test(`${String(size)} bytes`, async () => {
      const plaintext = randomBytes(size);
      const { body, card, header } = await send(plaintext);
      assert.deepEqual(await receive(body, card), plaintext);
      assert.equal(ageHeaderLength(body), header.length);
      assert.deepEqual(body.subarray(0, header.length), header);
    });
  }

  test("the header is found when the body arrives in 7-byte pieces", async () => {
    const plaintext = randomBytes(65537);
    const { body, card } = await send(plaintext);
    assert.deepEqual(await receive(body, card, 7), plaintext);
  });

  test("the body is a plain age file: age opens it without the card", async () => {
    const plaintext = randomBytes(1000);
    const { body } = await send(plaintext);
    const decrypter = new Decrypter();
    decrypter.addIdentity(request.identity);
    assert.deepEqual(await decrypter.decrypt(body), plaintext);
  });

  // Seen failing on 2026-12-17 with typage's payload nonce fixed at zero, and with its file key and
  // nonce both fixed (two files then encrypt alike, and chunks splice between them).
  test("each body has a fresh file key and payload nonce", async () => {
    const plaintext = randomBytes(100);
    const [x, y] = [await send(plaintext), await send(plaintext)];
    const nonce = (f: { body: Uint8Array; header: Uint8Array }) =>
      f.body.subarray(f.header.length, f.header.length + 16);
    assert.equal(nonce(x).length, 16);
    assert.notDeepEqual(nonce(x), nonce(y));
    assert.notDeepEqual(
      x.body.subarray(x.header.length + 16),
      y.body.subarray(y.header.length + 16),
    );
  });

  test("the card opens to the name, folder, type and size", async () => {
    const { card } = await send(randomBytes(10));
    const info = await openCard(card, request.identity, request.uploadKey);
    assert.deepEqual(
      [info.name, info.path, info.type, info.size],
      ["receipt.pdf", "Tax/2025", "application/pdf", 10],
    );
  });
});

describe("attacks", () => {
  const plaintext = randomBytes(3 * 65536 + 100); // four chunks
  const a = send(plaintext);
  const b = send(randomBytes(plaintext.length));

  test("positive control: the untampered file opens", async () => {
    const { body, card } = await a;
    assert.deepEqual(await receive(body, card), plaintext);
  });

  // Seen failing on 2026-12-17 with the tag check removed from openCard: the forged card opened.
  test("C9: a card not made with the upload key is refused", async () => {
    const forged = await send(plaintext, { uploadKey: stranger.uploadKey });
    await assert.rejects(
      receive(forged.body, forged.card),
      /the tag does not match/,
    );
  });

  // Seen failing on 2026-12-17 with the header comparison removed from decryptBody: the other body
  // opened under the card.
  test("C9: a real card with another body is refused", async () => {
    await assert.rejects(
      receive((await b).body, (await a).card),
      /not the one its card names/,
    );
  });

  // Seen failing on 2026-12-21 as decryptBody was: only the second was cancelled, so the rest of a
  // refused file went on arriving.
  test("a file refused by its header is not read further, and its download is cancelled", async () => {
    const { body, card } = await a;
    const info = await openCard(card, request.identity, request.uploadKey);
    for (const [what, bytes] of [
      ["a header that never ends", randomBytes(4 * 65536).fill(0x61)],
      ["another file", (await b).body],
      [
        "a header whose end is malformed",
        concat(
          body.subarray(0, 1626),
          randomBytes(1).fill(0x61),
          body.subarray(1627),
        ),
      ],
    ] as const) {
      let cancelled = false;
      let at = 0;
      const download = new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.enqueue(bytes.slice(at, (at += 16384)));
        },
        cancel() {
          cancelled = true;
        },
      });
      await assert.rejects(decryptBody(download, request.identity, info), what);
      assert.ok(cancelled, what);
      assert.ok(at < bytes.length, what);
    }
  });

  // Seen failing on 2026-12-17 with the Poly1305 tag check disabled in @noble/ciphers: the spliced file
  // opened, as garbage.
  test("C9: a real header over another payload is refused", async () => {
    const { card, header } = await a;
    const spliced = concat(
      header,
      (await b).body.subarray((await b).header.length),
    );
    await assert.rejects(receive(spliced, card), /invalid tag/);
  });

  // Seen failing on 2026-12-17 with the header comparison removed and typage's header MAC check
  // disabled: the file opened with the added stanza. With only our comparison removed, typage's header MAC
  // refused it.
  test("a stanza added to the header is refused", async () => {
    const { body, card, header } = await a;
    const end = header.length - (4 + 43 + 1); // where "--- " and the MAC begin
    assert.equal(
      new TextDecoder().decode(body.subarray(end - 1, end + 4)),
      "\n--- ",
    );
    const added = concat(
      body.subarray(0, end),
      utf8("-> grease\n\n"),
      body.subarray(end),
    );
    await assert.rejects(receive(added, card), /not the one its card names/);
  });

  // These three were seen failing on 2026-12-17 with the Poly1305 tag check disabled in
  // @noble/ciphers: each file opened, at the right length, with wrong bytes.
  test("a flipped bit in a chunk is refused", async () => {
    const { body, card, header } = await a;
    const altered = body.slice();
    const at = header.length + 16 + CHUNK + 1000;
    altered[at] = (altered[at] ?? 0) ^ 1;
    await assert.rejects(receive(altered, card), /invalid tag/);
  });

  test("swapped chunks are refused", async () => {
    const { body, card, header } = await a;
    const p = split(body, header.length);
    const [c0, c1, ...rest] = p.chunks;
    assert.ok(c0 && c1);
    await assert.rejects(
      receive(concat(p.header, p.nonce, c1, c0, ...rest), card),
      /invalid tag/,
    );
  });

  test("a chunk spliced in from another file is refused", async () => {
    const { body, card, header } = await a;
    const p = split(body, header.length);
    const q = split((await b).body, (await b).header.length);
    const [c0, , ...rest] = p.chunks;
    assert.ok(c0 && q.chunks[1]);
    await assert.rejects(
      receive(concat(p.header, p.nonce, c0, q.chunks[1], ...rest), card),
      /invalid tag/,
    );
  });

  // These two were seen failing on 2026-12-17 with the Poly1305 tag check disabled and
  // decryptBody's length check removed: each opened, short. With only the tag check disabled, the length
  // check refused them.
  test("a dropped last chunk is refused", async () => {
    const { body, card, header } = await a;
    const last = split(body, header.length).chunks.at(-1)?.length ?? 0;
    assert.equal(last, 100 + 16); // the setup has the chunk to drop
    await assert.rejects(
      receive(body.subarray(0, body.length - last), card),
      /invalid tag/,
    );
  });

  test("a body cut short in the middle of a chunk is refused", async () => {
    const { body, card } = await a;
    await assert.rejects(
      receive(body.subarray(0, body.length - 5000), card),
      /invalid tag/,
    );
  });

  // Seen failing on 2026-12-17 with decryptBody's length check removed.
  test("a body that does not match the size on its card is refused", async () => {
    const longer = await send(plaintext, { size: plaintext.length + 1 });
    const shorter = await send(plaintext, { size: plaintext.length - 1 });
    await assert.rejects(
      receive(longer.body, longer.card),
      /shorter than its card/,
    );
    await assert.rejects(
      receive(shorter.body, shorter.card),
      /longer than its card/,
    );
  });

  // Seen failing on 2026-12-17 with cards left unencrypted: another identity read the card.
  test("another identity cannot open the card", async () => {
    const { card } = await a;
    await assert.rejects(
      openCard(card, stranger.identity, request.uploadKey),
      /no identity matched/,
    );
  });
});

describe("cards", () => {
  const header = new Uint8Array(10);
  // The longest of each field, with a folder path that needs escaping in JSON: the card still fits.
  const limits = {
    name: "n".repeat(255),
    path: Array.from({ length: 64 }, () => 'aé"b'.repeat(3)).join("/") + "z",
    type: "t".repeat(127),
    size: Number.MAX_SAFE_INTEGER,
  };
  const badPaths = [
    "/a",
    "a/",
    "a//b",
    ".",
    "a/../b",
    "a/./b",
    "a\\b",
    "a\u0000",
    "a\u001fb",
    "a\u007f",
  ];

  // Seen failing on 2026-12-17 with the card's name limit raised in checkInfo, and on 2026-12-18 with
  // the folder check skipped.
  test("sealCard refuses fields outside the limits", async () => {
    const seal = (info: typeof limits) =>
      sealCard(info, header, request.uploadKey, request.recipient);
    assert.equal(utf8(limits.path).length, 1024);
    const longest = await seal(limits); // at the limits
    assert.ok(
      longest.length <= 4096,
      `card of ${String(longest.length)} bytes`,
    );
    assert.ok(await seal({ ...limits, path: "" })); // a file chosen on its own
    await assert.rejects(
      seal({ ...limits, path: limits.path + "x" }),
      /bad field: path/,
    );
    for (const path of badPaths)
      await assert.rejects(seal({ ...limits, path }), /bad field: path/, path);
    await assert.rejects(
      seal({ ...limits, name: "n".repeat(256) }),
      /bad field: name/,
    );
    await assert.rejects(
      seal({ ...limits, type: "t".repeat(128) }),
      /bad field: type/,
    );
    await assert.rejects(seal({ ...limits, size: -1 }), /bad field: size/);
    await assert.rejects(seal({ ...limits, size: 1.5 }), /bad field: size/);
  });

  // Seen failing on 2026-12-17 with the card's name limit raised, and with the field check removed
  // from jsonObject; on 2026-12-18 with the folder check skipped.
  test("a card that breaks the rules is refused even when correctly made", async () => {
    // A sender can skip sealCard, so opening checks everything again.
    const open = async (fields: Record<string, unknown>) => {
      const m = utf8(JSON.stringify(fields));
      const encrypter = new Encrypter();
      encrypter.addRecipient(request.recipient);
      const card = await encrypter.encrypt(
        concat(hmac(sha256, request.uploadKey, m), m),
      );
      return openCard(card, request.identity, request.uploadKey);
    };
    const good = { ...limits, header: toBase64url(sha256(header)) };
    assert.equal((await open(good)).name, limits.name); // positive control
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ ...good, name: "n".repeat(256) }, /bad field: name/],
      ...badPaths.map((path): [Record<string, unknown>, RegExp] => [
        { ...good, path },
        /bad field: path/,
      ]),
      [{ ...good, path: 1 }, /bad field: path/],
      [{ ...good, type: "t".repeat(128) }, /bad field: type/],
      [{ ...good, size: -1 }, /bad field: size/],
      [{ ...good, size: "1" }, /bad field: size/],
      [
        { ...good, header: toBase64url(new Uint8Array(31)) },
        /expected 32 bytes/,
      ],
      [{ ...good, extra: 1 }, /unexpected JSON fields/],
    ];
    for (const [fields, error] of cases)
      await assert.rejects(open(fields), error);
    await assert.rejects(
      openCard(new Uint8Array(4097), request.identity, request.uploadKey),
      /card too large/,
    );
  });
});

describe("ageHeaderLength", () => {
  // Seen failing on 2026-12-17 with the 4 KiB cap removed, and with the final line feed check removed.
  test("finds the end of a header and refuses what cannot be one", async () => {
    const { body, header } = await send(randomBytes(10));
    assert.equal(ageHeaderLength(body), header.length); // positive control
    assert.equal(
      ageHeaderLength(body.subarray(0, header.length - 1)),
      undefined,
    ); // not ended yet
    assert.throws(() => ageHeaderLength(new Uint8Array(4096)), /too long/);
    const malformed = body.slice(0, header.length);
    malformed[header.length - 1] = 0x20;
    assert.throws(() => ageHeaderLength(malformed), /malformed/);
  });

  // Seen failing on 2026-12-17 with the 4 KiB cap removed: decryptBody buffered the whole 1 MiB
  // looking for the header's end.
  test("a body whose header never ends is refused once 4 KiB has arrived", async () => {
    const card = await openCard(
      (await send(new Uint8Array(1))).card,
      request.identity,
      request.uploadKey,
    );
    await assert.rejects(
      decryptBody(
        streamOf(new Uint8Array(1 << 20), 1000),
        request.identity,
        card,
      ),
      /too long/,
    );
  });
});
