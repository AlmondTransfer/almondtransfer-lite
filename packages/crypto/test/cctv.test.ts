// Known-answer tests for the hybrid ML-KEM-768 + X25519 recipient: the 19 hybrid vectors of C2SP/CCTV
// age/testdata, through typage as this package uses it (FORMAT.md, Building blocks).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, test } from "node:test";
import { armor, Decrypter } from "age-encryption";

interface Vector {
  name: string;
  meta: Map<string, string>;
  body: Uint8Array;
}

async function parse(name: string, contents: Uint8Array): Promise<Vector> {
  const separator = Buffer.from(contents).indexOf("\n\n");
  const meta = new Map<string, string>();
  for (const line of new TextDecoder()
    .decode(contents.subarray(0, separator))
    .split("\n")) {
    const [key = "", value = ""] = line.split(": ", 2);
    meta.set(key, value);
  }
  let body = contents.subarray(separator + 2);
  if (meta.get("compressed") === "zlib") {
    const inflated = new Blob([body.slice()])
      .stream()
      .pipeThrough(new DecompressionStream("deflate"));
    body = new Uint8Array(await new Response(inflated).arrayBuffer());
  }
  if (meta.get("armored") === "yes")
    body = armor.decode(new TextDecoder().decode(body));
  return { name, meta, body };
}

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
const decrypter = (identity: string) => {
  const d = new Decrypter();
  d.addIdentity(identity);
  return d;
};
const stream = (bytes: Uint8Array) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });

// cctv-age's type declarations use `export =`, which TypeScript refuses in an ES module (TS1203), so the
// package is loaded untyped rather than switching off library checks for the whole project.
const cctvAge: string = "cctv-age";
const testkit = (await import(cctvAge)) as Record<
  string,
  Uint8Array | undefined
>;
const names = Object.keys(testkit).filter((name) =>
  /^(armor_)?hybrid/.test(name),
);

describe("CCTV age hybrid vectors", async () => {
  const vectors = await Promise.all(
    names.map((name) => parse(name, testkit[name] ?? new Uint8Array())),
  );

  test("all 19 hybrid vectors are present, both outcomes among them (positive control)", () => {
    assert.equal(vectors.length, 19);
    assert.ok(vectors.some((v) => v.meta.get("expect") === "success"));
    assert.ok(vectors.some((v) => v.meta.get("expect") !== "success"));
  });

  for (const v of vectors) {
    const identity = v.meta.get("identity") ?? "";
    if (v.meta.get("expect") === "success") {
      test(`${v.name}: decrypts to the expected payload`, async () => {
        assert.equal(
          sha256(await decrypter(identity).decrypt(v.body)),
          v.meta.get("payload"),
        );
        const streamed = await decrypter(identity).decrypt(stream(v.body));
        assert.equal(
          sha256(new Uint8Array(await new Response(streamed).arrayBuffer())),
          v.meta.get("payload"),
        );
      });
    } else {
      // Seen failing on 2026-12-17 with the Poly1305 tag check disabled in @noble/ciphers:
      // hybrid_bad_tag decrypted.
      test(`${v.name}: refused (${v.meta.get("expect") ?? ""})`, async () => {
        await assert.rejects(decrypter(identity).decrypt(v.body));
        await assert.rejects(async () => {
          const streamed = await decrypter(identity).decrypt(stream(v.body));
          await new Response(streamed).arrayBuffer();
        });
      });
    }
  }
});
