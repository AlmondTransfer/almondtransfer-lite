// The built app says only what the code makes true (L6; PRODUCT.md, "What it may say").
//
// Seen failing on 2026-12-18 with "military grade" added to how.ts and the app rebuilt. On 2026-12-19,
// with "Zero knowledge" added to how.ts as well, and, separately, with the first page's line under it
// changed to "We see nothing.".
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// The page holds the app's script and styles (D49), so it holds every word the app can say.
const built = readFileSync(
  new URL("../dist/index.html", import.meta.url),
  "utf8",
).toLowerCase();

test("the app never makes a claim PRODUCT.md forbids", () => {
  // Positive controls: the scan reads the pages' words.
  for (const allowed of [
    "end-to-end encrypted",
    "we can't open your files",
    "ml-kem-768 with x25519",
  ])
    assert.ok(
      built.includes(allowed),
      `"${allowed}" not found: is the build there?`,
    );
  for (const forbidden of [
    "military grade",
    "military-grade",
    "certified",
    "compliant",
    "fips",
    "government approved",
    "anonymous",
    "untraceable",
    "unhackable",
    "we verify who",
    "zero-knowledge",
  ])
    assert.ok(!built.includes(forbidden), `the app says "${forbidden}"`);
});

test('the app says "Zero knowledge" once, about the files only (D63)', () => {
  const said = built.split("zero knowledge").length - 1;
  assert.equal(said, 1, `the app says "zero knowledge" ${String(said)} times`);
  assert.match(
    built,
    /zero knowledge["'`],\s*["'`]we can't open your files\. only you can\./,
  );
});
