// Seen failing on 2026-12-18:
// - "made safe": with the reserved-name check removed.
// - "never repeat": with the renaming loop skipped, and with names compared as they are (no case or
//   Unicode folding).
import assert from "node:assert/strict";
import { test } from "node:test";
import { safeName, zipPaths } from "../src/names.ts";

test("a name is made safe to save on every system", () => {
  assert.equal(safeName("2025 T4 slip.pdf"), "2025 T4 slip.pdf");
  assert.equal(safeName("Résumé 履歴書.pdf"), "Résumé 履歴書.pdf");
  assert.equal(safeName('a/b\\c<d>e:f"g|h?i*j'), "a_b_c_d_e_f_g_h_i_j");
  assert.equal(safeName("tab\there\u0000\u007f"), "tab_here__");
  assert.equal(safeName("lone \ud800 surrogate"), "lone _ surrogate");
  assert.equal(safeName("ends with dots. . ."), "ends with dots");
  assert.equal(safeName(".."), "file");
  assert.equal(safeName(""), "file");
  assert.equal(safeName("CON"), "_CON");
  assert.equal(safeName("nul.txt"), "_nul.txt");
  assert.equal(safeName("console.log"), "console.log");
});

test("zip paths keep the folders and never repeat, even ignoring case and Unicode form", () => {
  const paths = zipPaths([
    { path: "", name: "receipt.pdf" },
    { path: "", name: "Receipt.pdf" },
    { path: "", name: "receipt.pdf" },
    { path: "Tax/2025", name: "T4.pdf" },
    { path: "Tax", name: "2025" },
    { path: "", name: "Café.txt" },
    { path: "", name: "Café.txt" },
    { path: "", name: "notes" },
    { path: "", name: "notes" },
  ]);
  assert.deepEqual(paths, [
    "receipt.pdf",
    "Receipt (2).pdf",
    "receipt (3).pdf",
    "Tax/2025/T4.pdf",
    "Tax/2025 (2)",
    "Café.txt",
    "Café (2).txt",
    "notes",
    "notes (2)",
  ]);
  const keys = paths.map((path) => path.normalize("NFC").toLowerCase());
  assert.equal(new Set(keys).size, paths.length);
});
