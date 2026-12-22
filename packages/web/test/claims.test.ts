// The built app, and what search engines and AI tools are told of it, say only what the code makes true
// (L6; PRODUCT.md, "What it may say").
//
// Seen failing on 2026-12-18 with "military grade" added to how.ts and the app rebuilt. On 2026-12-19,
// with "Zero knowledge" added to how.ts as well, and, separately, with the first page's line under it
// changed to "We see nothing.". On 2026-12-19, "what search engines are told": with "certified" added
// to the FAQ's description in build.ts, and with "anonymous" added to llms.txt's summary. On 2026-12-22,
// with the line under "Zero knowledge" changed for sharing (D71) before this test was.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  SITE_PAGES,
  appData,
  headFor,
  llmsTxtFor,
  robotsTxtFor,
} from "../build.ts";

const FORBIDDEN = [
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
];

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
  for (const forbidden of FORBIDDEN)
    assert.ok(!built.includes(forbidden), `the app says "${forbidden}"`);
});

test("what search engines and AI tools are told makes no claim PRODUCT.md forbids", () => {
  const origin = "https://example.app";
  const told = [
    ...SITE_PAGES.map((page) =>
      headFor({
        title: page.path,
        description: page.description,
        origin,
        path: page.path,
      }),
    ),
    JSON.stringify(appData(origin)),
    llmsTxtFor(origin, true),
    robotsTxtFor(origin),
  ]
    .join("\n")
    .toLowerCase();
  // Positive controls: the scan reads each of them.
  for (const allowed of [
    "ml-kem-768 and x25519 together", // How it works' description
    "post-quantum: ml-kem-768 with x25519 (hybrid)", // the structured data
    "in the age file format", // llms.txt
    "og:image:alt", // the link preview
  ])
    assert.ok(told.includes(allowed), `"${allowed}" not found`);
  for (const forbidden of FORBIDDEN)
    assert.ok(!told.includes(forbidden), `they are told "${forbidden}"`);
});

test('the app says "Zero knowledge" once, about the files only (D63)', () => {
  const said = built.split("zero knowledge").length - 1;
  assert.equal(said, 1, `the app says "zero knowledge" ${String(said)} times`);
  assert.match(
    built,
    /zero knowledge["'`],\s*["'`]we can't open your files\. only someone with the right link can\./,
  );
});
