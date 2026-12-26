// Received files, for the inbox (inbox.ts) and for whoever opens a share (shared.ts): saving them, and
// listing what is inside. Names are decrypted here and shown as text only.
import {
  ClientError,
  downloadFile,
  listFiles,
  zipStream,
  type Api,
  type ReceivedFile,
} from "@almondtransfer-lite/client";
import { passwordRoot } from "@almondtransfer-lite/crypto";
import { h, icons, type Child } from "./dom.ts";
import { holdPage } from "./leave.ts";
import { safeName, zipPaths } from "./names.ts";
import { startSaving } from "./save.ts";
import { codeOf, plural, problem, size } from "./words.ts";

/** The root of the keys, from a link's secret and a password. Fails if they do not open the files. */
export async function rootWith(
  api: Api,
  id: string,
  secret: Uint8Array,
  password: string,
): Promise<Uint8Array> {
  const root = await passwordRoot(secret, password);
  try {
    await listFiles(api, id, root);
    return root;
  } catch (error) {
    root.fill(0);
    throw error;
  }
}

export const bytesIn = (files: readonly ReceivedFile[]) =>
  files.reduce((sum, file) => sum + file.card.size, 0);

/** Shown on phones only (app.css), above 1 GB. */
export const phoneNote = (files: readonly ReceivedFile[]) =>
  bytesIn(files) > 1024 ** 3 &&
  h("p", { class: "phone-note" }, "Large download: a computer works best.");

/** Downloads files and saves them: one as itself, several as one .zip made on this device, with their
 * folders. `tell` shows how it goes. */
export async function saveFiles(
  api: Api,
  root: Uint8Array,
  files: readonly ReceivedFile[],
  zipName: string,
  tell: (...said: Child[]) => void,
): Promise<void> {
  const failed = (code: string) =>
    h("span", { class: "dl-error" }, problem(code));
  const one = files.length === 1 ? files[0] : undefined;
  const total = bytesIn(files);
  const paths = zipPaths(files.map((file) => file.card));
  let saving;
  try {
    // First, while the click still counts: Chromium's save dialog needs it.
    saving = await startSaving(
      one ? safeName(one.card.name) : zipName,
      total + files.length * 1024,
    );
  } catch (error) {
    tell(failed(codeOf(error)));
    return;
  }
  const release = holdPage();
  let done = 0;
  let shown = 0;
  const filled = h("span", { class: "is-go" });
  const bar = h(
    "div",
    {
      class: "bar",
      attrs: {
        role: "progressbar",
        "aria-label": "Download",
        "aria-valuemin": "0",
        "aria-valuemax": "100",
        "aria-valuenow": "0",
      },
    },
    filled,
  );
  const percent = h(
    "b",
    { attrs: { "aria-hidden": "true" } },
    "Downloading 0%",
  );
  tell(h("div", { class: "dl" }, percent, bar));
  const counted = (stream: ReadableStream<Uint8Array>) =>
    stream.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          done += chunk.length;
          const now = Math.floor((100 * done) / Math.max(1, total));
          if (now !== shown) {
            shown = now;
            percent.textContent = `Downloading ${String(now)}%`;
            filled.style.width = `${String(now)}%`;
            bar.setAttribute("aria-valuenow", String(now));
          }
          controller.enqueue(chunk);
        },
      }),
    );
  try {
    const stream = one
      ? counted(await downloadFile(api, one, root))
      : zipStream(
          files.map((file, index) => ({
            path: paths[index] ?? "file",
            size: file.card.size,
            modified: new Date(file.arrivedAt),
            open: async () => counted(await downloadFile(api, file, root)),
          })),
        );
    await saving.save(stream);
    tell(
      saving.link && saving.link.href !== ""
        ? h(
            "span",
            { class: "dl-ready" },
            h("b", {}, "Ready."),
            " Didn't start? ",
            saving.link,
          )
        : h("b", {}, "Saved."),
    );
  } catch (error) {
    tell(failed(error instanceof ClientError ? error.code : "download-failed"));
  } finally {
    release();
  }
}

export interface Folder {
  folders: Map<string, Folder>;
  files: ReceivedFile[];
  count: number;
  bytes: number;
}

/** The files' folders, each with its files and the count and size of everything in it. */
export function treeOf(files: readonly ReceivedFile[]): Folder {
  const folder = (): Folder => ({
    folders: new Map(),
    files: [],
    count: 0,
    bytes: 0,
  });
  const root = folder();
  for (const file of files) {
    let at = root;
    for (const name of file.card.path === "" ? [] : file.card.path.split("/")) {
      const next = at.folders.get(name) ?? folder();
      at.folders.set(name, next);
      next.count++;
      next.bytes += file.card.size;
      at = next;
    }
    at.files.push(file);
  }
  return root;
}

const TREE_ROWS = 200;

/** "See what's inside": the names, in their folders, as they will be saved. */
export function insideList(files: readonly ReceivedFile[]): HTMLElement {
  const rows: HTMLElement[] = [];
  const row = (depth: number, name: string, folder: boolean, meta: string) =>
    h(
      "li",
      { class: `depth-${String(Math.min(depth, 4))}` },
      h(
        "span",
        { class: folder ? "name is-folder" : "name" },
        folder ? icons.folder() : icons.file(),
        safeName(name),
      ),
      h("span", { class: "size" }, meta),
    );
  const walk = (folder: Folder, depth: number) => {
    for (const [name, sub] of [...folder.folders].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      if (rows.length >= TREE_ROWS) return;
      rows.push(
        row(
          depth,
          name,
          true,
          `${plural(sub.count, "file")} · ${size(sub.bytes)}`,
        ),
      );
      walk(sub, depth + 1);
    }
    for (const file of folder.files) {
      if (rows.length >= TREE_ROWS) return;
      rows.push(row(depth, file.card.name, false, size(file.card.size)));
    }
  };
  walk(treeOf(files), 0);
  if (rows.length >= TREE_ROWS)
    rows.push(
      h(
        "li",
        {},
        h("span", { class: "name" }, "And more: download to see everything."),
      ),
    );
  return h(
    "details",
    { class: "inside" },
    h(
      "summary",
      {},
      h("span", { class: "closed-text" }, "See what's inside"),
      h("span", { class: "open-text" }, "Hide what's inside"),
    ),
    h("ul", { class: "tree" }, ...rows),
  );
}
