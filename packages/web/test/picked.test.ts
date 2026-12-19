// Choosing files on the send page: the same file chosen twice is sent once.
//
// Seen failing on 2026-12-18: with addNew not checking what is already listed; and, separately, with a
// folder chosen again listed twice instead of joining the folder already there.
import assert from "node:assert/strict";
import { test } from "node:test";
import { addNew, type Item } from "../src/picked.ts";

const day = Date.UTC(2026, 11, 18);
const file = (name: string, text: string, modified = day) =>
  new File([text], name, { lastModified: modified });
const loose = (picked: File): Item => ({
  kind: "file",
  name: picked.name,
  files: [{ file: picked, path: "" }],
});
const folder = (name: string, ...files: [string, File][]): Item => ({
  kind: "folder",
  name,
  files: files.map(([path, picked]) => ({ file: picked, path })),
});
const count = (items: readonly Item[]) =>
  items.reduce((sum, item) => sum + item.files.length, 0);

test("a file chosen again is left out, and counted", () => {
  const items: Item[] = [];
  assert.equal(addNew(items, [loose(file("a.pdf", "aaaa"))]), 0);
  assert.equal(addNew(items, [loose(file("a.pdf", "aaaa"))]), 1);
  assert.deepEqual(
    items.map((item) => item.name),
    ["a.pdf"],
  );
  // The same name with another size or date is another file.
  assert.equal(addNew(items, [loose(file("a.pdf", "aaaaa"))]), 0);
  assert.equal(addNew(items, [loose(file("a.pdf", "aaaa", day + 1))]), 0);
  assert.equal(count(items), 3);
  // Twice in one choice: kept once.
  const b = file("b.txt", "b");
  assert.equal(addNew(items, [loose(b), loose(b)]), 1);
  assert.equal(count(items), 4);
});

test("a folder chosen again adds only its new files, to the folder already listed", () => {
  const items: Item[] = [];
  const one = file("1.txt", "one");
  const two = file("2.txt", "two");
  assert.equal(addNew(items, [folder("Tax", ["Tax", one])]), 0);
  assert.equal(
    addNew(items, [folder("Tax", ["Tax", one], ["Tax/Sub", two])]),
    1,
  );
  assert.equal(items.length, 1);
  assert.deepEqual(
    items[0]?.files.map((picked) => `${picked.path}/${picked.file.name}`),
    ["Tax/1.txt", "Tax/Sub/2.txt"],
  );
  // Nothing new: nothing listed, nothing changed.
  assert.equal(addNew(items, [folder("Tax", ["Tax", one])]), 1);
  assert.equal(count(items), 2);
  // The same file loose, outside the folder, goes to another place: it is not the same.
  assert.equal(addNew(items, [loose(one)]), 0);
  assert.equal(items.length, 2);
});
