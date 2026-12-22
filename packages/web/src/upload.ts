// Choosing files and folders, and sending them up: for a request (send.ts) and for a share (share.ts).
// The files go one at a time, each a part at a time (L4).
import type { FileLike, SendOptions } from "@almondtransfer-lite/client";
import { bodySize } from "@almondtransfer-lite/crypto";
import { h, fill, icons, type Child } from "./dom.ts";
import { button, page } from "./layout.ts";
import { holdPage } from "./leave.ts";
import {
  addNew,
  badName,
  fromDrop,
  fromFiles,
  fromFolderInput,
  typeOf,
  type Item,
  type Picked,
} from "./picked.ts";
import { plural, size, timeLeft, typeLabel } from "./words.ts";

/** Asks before the page is left from the first file chosen until all have gone up (D62). */
let unsent: (() => void) | undefined;
export function keepUnsent(on: boolean): void {
  if (on) unsent ??= holdPage();
  else {
    unsent?.();
    unsent = undefined;
  }
}

export const allFiles = (items: readonly Item[]) =>
  items.flatMap((item) => item.files);
export const bytesOf = (files: readonly Picked[]) =>
  files.reduce((sum, picked) => sum + picked.file.size, 0);

function itemMeta(item: Item): string {
  if (item.kind === "file") return size(bytesOf(item.files));
  const folders = new Set(item.files.map((picked) => picked.path)).size - 1;
  return `Folder · ${plural(item.files.length, "file")}${folders > 0 ? ` in ${plural(folders, "folder")}` : ""} · ${size(bytesOf(item.files))}`;
}

/** A row for a file or a folder: what it is, its name, a line under it, and what stands beside it. */
export const itemRow = (
  kind: Item["kind"],
  name: string,
  meta: Child,
  ...beside: Child[]
) =>
  h(
    "li",
    { class: "item" },
    h(
      "span",
      { class: "type", attrs: { "aria-hidden": "true" } },
      kind === "folder" ? icons.folder() : typeLabel(name),
    ),
    h(
      "div",
      {},
      h("p", { class: "item-name" }, name),
      typeof meta === "string" ? h("p", { class: "item-meta" }, meta) : meta,
    ),
    ...beside,
  );

/** The files and folders with the same words beside each, such as "Sent". */
export const doneRows = (items: readonly Item[], did: string) =>
  h(
    "ul",
    { class: "rows", attrs: { "aria-label": did } },
    ...items.map((item) =>
      itemRow(
        item.kind,
        item.name,
        itemMeta(item),
        h("span", { class: "state state-go is-done" }, did),
      ),
    ),
  );

/**
 * The box to drop files in or choose them with, and the list of what was chosen. `go` is the button that
 * sends them up: it counts the files, and is off while there are none or `stops` gives a reason.
 */
export function filePicker(options: {
  items: Item[];
  /** Over the list, such as "Ready to send". */
  ready: string;
  hint?: string;
  go: HTMLButtonElement;
  said: HTMLElement;
  stops: (files: readonly Picked[]) => string | undefined;
}) {
  const { items, go, said } = options;
  const chooser = (folder: boolean) =>
    h("input", {
      class: "vh",
      attrs: {
        type: "file",
        ...(folder ? { webkitdirectory: "" } : { multiple: "" }),
        tabindex: "-1",
        "aria-hidden": "true",
      },
    });
  const filesInput = chooser(false);
  const folderInput = chooser(true);
  const list = h("ul", { attrs: { "aria-label": options.ready } });
  const head = h("div", { class: "list-head" });
  const label = go.firstChild;
  const verb = label?.textContent ?? "";

  const add = (more: Item[]) => {
    const left = addNew(items, more);
    draw(
      left === 0
        ? ""
        : left === 1
          ? "That file is already in the list."
          : `${String(left)} files are already in the list.`,
    );
  };
  filesInput.addEventListener("change", () => {
    if (filesInput.files) add(fromFiles(filesInput.files));
    filesInput.value = "";
  });
  folderInput.addEventListener("change", () => {
    if (folderInput.files) add(fromFolderInput(folderInput.files));
    folderInput.value = "";
  });

  const drop = h(
    "div",
    {
      class: "drop",
      on: {
        dragover: (event) => {
          event.preventDefault();
          drop.classList.add("is-over");
        },
        dragleave: () => {
          drop.classList.remove("is-over");
        },
        drop: (event) => {
          event.preventDefault();
          drop.classList.remove("is-over");
          const transfer = (event as DragEvent).dataTransfer;
          if (transfer) void fromDrop(transfer).then(add);
        },
      },
    },
    icons.upload(),
    h(
      "p",
      { class: "drop-title" },
      h("span", { class: "on-desk" }, "Drop files or folders here"),
      h("span", { class: "on-phone" }, "Add files or a folder"),
    ),
    h("p", { class: "drop-or" }, "or"),
    h(
      "div",
      { class: "drop-buttons" },
      button(
        "Choose files",
        "quiet",
        () => {
          filesInput.click();
        },
        icons.file(),
      ),
      button(
        "Choose a folder",
        "quiet",
        () => {
          folderInput.click();
        },
        icons.folder(),
      ),
    ),
    options.hint !== undefined && h("p", { class: "hint" }, options.hint),
    filesInput,
    folderInput,
  );

  /** What stops these files going up, or undefined. */
  function blocker(files: readonly Picked[]): string | undefined {
    if (files.length === 0) return undefined;
    const bad = files.map(badName).find((name) => name !== undefined);
    if (bad !== undefined)
      return `This name can't be sent: ${bad}. Rename it and try again.`;
    return options.stops(files);
  }

  /** Draws the list, and says what stops it, else `note`. */
  function draw(note = "") {
    const files = allFiles(items);
    keepUnsent(files.length > 0);
    fill(
      head,
      h("h2", {}, options.ready),
      h(
        "span",
        {},
        `${plural(files.length, "file")} · ${size(bytesOf(files))}`,
      ),
    );
    head.hidden = files.length === 0;
    fill(
      list,
      ...items.map((item, index) =>
        itemRow(
          item.kind,
          item.name,
          itemMeta(item),
          h(
            "button",
            {
              class: "text-btn",
              attrs: { type: "button", "aria-label": `Remove ${item.name}` },
              on: {
                click: () => {
                  items.splice(index, 1);
                  draw();
                },
              },
            },
            "Remove",
          ),
        ),
      ),
    );
    const stop = blocker(files);
    said.textContent = stop ?? note;
    go.disabled = files.length === 0 || stop !== undefined;
    if (label)
      label.textContent =
        files.length === 0 ? verb : `${verb} ${plural(files.length, "file")}`;
  }

  return { parts: [drop, head, list], draw };
}

interface Row {
  item: Item;
  state: HTMLElement;
  meta: HTMLElement;
  bar: HTMLElement;
  sent: number;
}

/**
 * Sends the files up with `send`, one after another, on a page that shows how far they are. `done` holds
 * those that have arrived: they are not sent again. Fails as soon as one does, or with "stopped".
 */
export async function uploadAll(options: {
  items: readonly Item[];
  done: Set<Picked>;
  /** Such as "Sending", "Sent" and "Stop sending"; and what the page says once all have arrived. */
  words: { doing: string; did: string; stop: string; until: string };
  side: Child[];
  send: (
    file: FileLike,
    options: Required<Pick<SendOptions, "path" | "signal" | "onProgress">>,
  ) => Promise<void>;
  /** Called as the last file arrives. If it fails, so does the upload. */
  finished: () => void | Promise<void>;
}): Promise<void> {
  const { items, done, words } = options;
  keepUnsent(true);
  const files = allFiles(items);
  const bodies = new Map(
    files.map((picked) => [picked, bodySize(picked.file.size)]),
  );
  const bodyOf = (all: Iterable<Picked>) =>
    [...all].reduce((sum, picked) => sum + (bodies.get(picked) ?? 0), 0);
  const totalBody = bodyOf(files);
  const stop = new AbortController();
  const percent = h("span", { class: "overall-pct" }, "0%");
  const overallBar = h("span", { class: "is-go" });
  const overallMeta = h("p", { class: "overall-meta" });
  const rows: Row[] = items.map((item) => ({
    item,
    state: h("span", { class: "state state-wait" }, "Waiting"),
    meta: h("p", { class: "item-meta" }, itemMeta(item)),
    bar: h("span", {}),
    sent: item.files.filter((picked) => done.has(picked)).length,
  }));
  page({
    title: words.doing,
    side: options.side,
    main: [
      h(
        "section",
        { class: "overall", attrs: { "aria-label": "Progress" } },
        h(
          "div",
          { class: "overall-line" },
          h("h2", {}, `${words.doing} ${plural(files.length, "file")}`),
          percent,
        ),
        h("div", { class: "bar" }, overallBar),
        overallMeta,
        h(
          "p",
          { class: "keep-open" },
          `Files are encrypted on this device before they leave it. Keep this page open until ${words.until}.`,
        ),
      ),
      h(
        "ul",
        { class: "rows", attrs: { "aria-label": "Files" } },
        ...rows.map((row) =>
          itemRow(
            row.item.kind,
            row.item.name,
            row.meta,
            row.state,
            h("div", { class: "bar" }, row.bar),
          ),
        ),
      ),
      h(
        "p",
        { class: "note" },
        button(words.stop, "text", () => {
          stop.abort();
        }),
      ),
    ],
  });

  const started = Date.now();
  /** Draws a row and the whole, with `uploading` bytes of the row's current file gone up so far. */
  const show = (row: Row, uploading?: number) => {
    if (row.sent === row.item.files.length) {
      row.state.className = "state state-go is-done";
      row.state.textContent = words.did;
      row.bar.className = "is-go";
      row.bar.style.width = "100%";
    } else if (uploading !== undefined) {
      // Each part is encrypted on this device just before it is sent, so one state covers both.
      const arrived = bodyOf(row.item.files.filter((file) => done.has(file)));
      const pct = Math.floor(
        (100 * (arrived + uploading)) / Math.max(1, bodyOf(row.item.files)),
      );
      row.state.className = "state state-go";
      row.state.textContent = `${words.doing} ${String(pct)}%`;
      row.bar.className = "is-go";
      row.bar.style.width = `${String(pct)}%`;
    }
    if (row.item.kind === "folder")
      row.meta.textContent = `Folder · ${String(row.sent)} of ${plural(row.item.files.length, "file")} ${words.did.toLowerCase()} · ${size(bytesOf(row.item.files))}`;
    const uploaded = bodyOf(done) + (uploading ?? 0);
    const share = Math.floor((100 * uploaded) / Math.max(1, totalBody));
    percent.textContent = `${String(share)}%`;
    overallBar.style.width = `${String(share)}%`;
    const elapsed = Date.now() - started;
    const rate = uploaded / Math.max(1, elapsed);
    const left =
      rate > 0 && elapsed > 5000
        ? ` · about ${timeLeft((totalBody - uploaded) / rate)} left`
        : "";
    overallMeta.textContent = `${size(Math.min(uploaded, totalBody))} of ${size(totalBody)}${left}`;
  };
  for (const row of rows) show(row);

  for (const row of rows)
    for (const picked of row.item.files) {
      if (done.has(picked)) continue;
      const file = {
        name: picked.file.name,
        type: typeOf(picked.file),
        size: picked.file.size,
        stream: () => picked.file.stream(),
      };
      await options.send(file, {
        path: picked.path,
        signal: stop.signal,
        onProgress: (progress) => {
          show(row, progress.uploaded);
        },
      });
      done.add(picked);
      row.sent++;
      show(row);
    }
  await options.finished();
}

/** The page after a failure or a stop: `said` says how it stands, `again` goes on, `over` starts anew. */
export function stoppedPage(options: {
  title: string;
  side: Child[];
  said: HTMLElement;
  again: string;
  goOn: () => void;
  over: () => void;
}): void {
  page({
    title: options.title,
    side: options.side,
    main: [
      h("h2", { class: "sent-title" }, options.title),
      options.said,
      h(
        "div",
        { class: "card-actions more" },
        button(options.again, "main", options.goOn, icons.arrow()),
        button("Start over", "quiet", options.over),
      ),
    ],
  });
}
