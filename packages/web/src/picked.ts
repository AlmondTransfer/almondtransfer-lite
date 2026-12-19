// The files and folders a sender chooses, from the two buttons or a drop. A folder keeps its structure
// through each file's path: the folders it was in, the chosen folder first (FORMAT.md section 4).
import { isFolderName } from "@almondtransfer-lite/crypto";

export interface Picked {
  file: File;
  /** Folders joined with "/"; "" for a file chosen on its own. */
  path: string;
}

/** One row on the sender's page: a file, or a folder with everything in it. */
export interface Item {
  kind: "file" | "folder";
  name: string;
  files: Picked[];
}

/** Files nobody means to send. */
const SKIP = new Set([".DS_Store", "Thumbs.db", "desktop.ini"]);
/** Enough to report "too many" without reading a whole disk. */
const MOST = 2000;

const keep = (name: string) => !SKIP.has(name);

/** A file as this page knows it: where it goes, its name, size and date. */
const keyOf = (picked: Picked) =>
  [
    picked.path,
    picked.file.name,
    String(picked.file.size),
    String(picked.file.lastModified),
  ].join("\u0000");

/**
 * Adds `more` to `items`, leaving out every file already there. A folder chosen again adds only its new
 * files, to the folder already listed. Returns how many files were left out.
 */
export function addNew(items: Item[], more: readonly Item[]): number {
  const seen = new Set(items.flatMap((item) => item.files.map(keyOf)));
  let left = 0;
  for (const item of more) {
    const files = item.files.filter((picked) => {
      const key = keyOf(picked);
      if (seen.has(key)) {
        left++;
        return false;
      }
      seen.add(key);
      return true;
    });
    if (files.length === 0) continue;
    const listed =
      item.kind === "folder"
        ? items.find((old) => old.kind === "folder" && old.name === item.name)
        : undefined;
    if (listed) listed.files.push(...files);
    else items.push({ ...item, files });
  }
  return left;
}

export function fromFiles(list: FileList): Item[] {
  return [...list]
    .filter((file) => keep(file.name))
    .map((file) => ({
      kind: "file",
      name: file.name,
      files: [{ file, path: "" }],
    }));
}

/** From a folder input: each file's webkitRelativePath starts with the chosen folder's name. */
export function fromFolderInput(list: FileList): Item[] {
  const folders = new Map<string, Picked[]>();
  for (const file of [...list].slice(0, MOST)) {
    if (!keep(file.name)) continue;
    const parts = file.webkitRelativePath.split("/");
    parts.pop();
    const top = parts[0];
    if (top === undefined) continue;
    const picked = folders.get(top) ?? [];
    picked.push({ file, path: parts.join("/") });
    folders.set(top, picked);
  }
  return [...folders].map(([name, files]) => ({ kind: "folder", name, files }));
}

const fileOf = (entry: FileSystemFileEntry) =>
  new Promise<File>((resolve, reject) => {
    entry.file(resolve, reject);
  });

async function entriesOf(
  directory: FileSystemDirectoryEntry,
): Promise<FileSystemEntry[]> {
  const reader = directory.createReader();
  const all: FileSystemEntry[] = [];
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    if (batch.length === 0 || all.length > MOST) return all;
    all.push(...batch);
  }
}

async function walk(
  entry: FileSystemEntry,
  path: string,
  into: Picked[],
): Promise<void> {
  if (into.length > MOST) return;
  if (entry.isFile) {
    if (keep(entry.name))
      into.push({ file: await fileOf(entry as FileSystemFileEntry), path });
    return;
  }
  const inside = path === "" ? entry.name : `${path}/${entry.name}`;
  for (const child of await entriesOf(entry as FileSystemDirectoryEntry))
    await walk(child, inside, into);
}

/** From a drop. The entries must be taken while the drop event runs; reading them can come after. */
export function fromDrop(transfer: DataTransfer): Promise<Item[]> {
  const entries = [...transfer.items]
    .filter((item) => item.kind === "file")
    .map((item) => item.webkitGetAsEntry())
    .filter((entry): entry is FileSystemEntry => entry !== null);
  return Promise.all(
    entries.map(async (entry): Promise<Item> => {
      const files: Picked[] = [];
      await walk(entry, "", files);
      return {
        kind: entry.isFile ? "file" : "folder",
        name: entry.name,
        files,
      };
    }),
  ).then((items) => items.filter((item) => item.files.length > 0));
}

const bytes = (text: string) => new TextEncoder().encode(text).length;

/** Why a file cannot be sent as it is, or undefined. The card's rules, checked before anything is sent. */
export function badName(picked: Picked): string | undefined {
  if (bytes(picked.file.name) > 255) return picked.file.name;
  if (
    picked.path !== "" &&
    (bytes(picked.path) > 1024 || !picked.path.split("/").every(isFolderName))
  )
    return picked.path;
  return undefined;
}

/** A type the card can hold, or none. */
export const typeOf = (file: File) =>
  bytes(file.type) <= 127 ? file.type : "";
