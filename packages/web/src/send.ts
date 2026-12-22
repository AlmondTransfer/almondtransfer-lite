// Screen 2 (PRODUCT.md): send files and folders to a request. Everything sent with one press is one
// sending, and the files go one at a time, each a part at a time (L4).
import {
  newDeliveryId,
  openRequest,
  sendFile,
  type Api,
  type OpenedRequest,
  type SendProgress,
} from "@almondtransfer-lite/client";
import { bodySize, fromBase64url } from "@almondtransfer-lite/crypto";
import { codeOf } from "./ask.ts";
import { h, fill, icons } from "./dom.ts";
import { armHumanCheck, humanToken } from "./human.ts";
import { button, page, pqMark, status } from "./layout.ts";
import { holdPage } from "./leave.ts";
import {
  badName,
  addNew,
  fromDrop,
  fromFiles,
  fromFolderInput,
  typeOf,
  type Item,
  type Picked,
} from "./picked.ts";
import { rememberedLinkKey, rememberLinkKey } from "./store.ts";
import { plural, problem, size, timeLeft } from "./words.ts";

/** Asks before the page is left from the first file chosen until all are sent (D62). */
let unsent: (() => void) | undefined;
function keepUnsent(on: boolean): void {
  if (on) unsent ??= holdPage();
  else {
    unsent?.();
    unsent = undefined;
  }
}

export async function sendPage(
  api: Api,
  id: string,
  fragment: string,
): Promise<void> {
  if (fragment !== "") rememberLinkKey(id, fragment);
  const text = fragment || rememberedLinkKey(id) || "";
  let key: Uint8Array;
  try {
    key = fromBase64url(text, 32);
  } catch {
    notice("This link is incomplete", problem("bad-link"));
    return;
  }
  page({
    title: "Send files",
    side: [],
    main: [status("Opening the request…")],
  });
  let request: OpenedRequest;
  try {
    request = await openRequest(api, id, key);
  } catch (error) {
    notice("This link doesn't work", problem(codeOf(error)));
    return;
  } finally {
    key.fill(0);
  }
  if (!request.open) {
    notice("This request is closed", problem("closed"));
    return;
  }
  choose(api, request);
}

function notice(title: string, sentence: string): void {
  page({
    title,
    side: [h("h1", { class: "title" }, title)],
    main: [h("p", { class: "sent-text" }, sentence)],
  });
}

function requestBox(request: OpenedRequest): HTMLElement {
  const name = request.note.name || "Files requested";
  return h(
    "section",
    { class: "request", attrs: { "aria-label": "Who is asking" } },
    h("span", { class: "request-tag" }, "Request"),
    h("h1", { class: "title" }, name),
    request.note.message &&
      h("p", { class: "request-msg" }, request.note.message),
    h(
      "p",
      { class: "request-limits" },
      `Up to ${plural(request.filesLeft, "more file")}, ${size(request.bytesLeft)} in all · link works for ${timeLeft(request.expiresAt - Date.now())} more`,
    ),
    h(
      "p",
      { class: "request-warn" },
      "This request was written by the person who sent you the link. We don't know who they are: send files only to people you trust. ",
      h(
        "a",
        { attrs: { href: `/report#${request.requestId}` } },
        "Report this request",
      ),
    ),
  );
}

const typeLabel = (name: string) => {
  const ext = /\.([A-Za-z0-9]{1,4})$/.exec(name)?.[1];
  return ext ? ext.toUpperCase() : "FILE";
};

function badge(item: Item): HTMLElement {
  return item.kind === "folder"
    ? h(
        "span",
        { class: "type", attrs: { "aria-hidden": "true" } },
        icons.folder(),
      )
    : h(
        "span",
        { class: "type", attrs: { "aria-hidden": "true" } },
        typeLabel(item.name),
      );
}

const total = (items: readonly Item[]) =>
  items.reduce((sum, item) => sum + item.files.length, 0);
const bytesOf = (files: readonly Picked[]) =>
  files.reduce((sum, picked) => sum + picked.file.size, 0);
const allFiles = (items: readonly Item[]) =>
  items.flatMap((item) => item.files);

function itemMeta(item: Item): string {
  if (item.kind === "file") return size(bytesOf(item.files));
  const folders = new Set(item.files.map((picked) => picked.path)).size - 1;
  return `Folder · ${plural(item.files.length, "file")}${folders > 0 ? ` in ${plural(folders, "folder")}` : ""} · ${size(bytesOf(item.files))}`;
}

/** What stops these files being sent, or undefined. */
function blocker(
  request: OpenedRequest,
  items: readonly Item[],
): string | undefined {
  const files = allFiles(items);
  if (files.length === 0) return undefined;
  const bad = files.map(badName).find((name) => name !== undefined);
  if (bad !== undefined)
    return `This name can't be sent: ${bad}. Rename it and try again.`;
  if (files.length > request.filesLeft)
    return `That is ${plural(files.length, "file")}; this request takes ${plural(request.filesLeft, "more file")}.`;
  if (bytesOf(files) > request.bytesLeft)
    return `That is ${size(bytesOf(files))}; this request takes ${size(request.bytesLeft)} more.`;
  return undefined;
}

function choose(api: Api, request: OpenedRequest, kept: Item[] = []): void {
  armHumanCheck();
  const items: Item[] = kept;
  const filesInput = h("input", {
    class: "vh",
    attrs: {
      type: "file",
      multiple: "",
      tabindex: "-1",
      "aria-hidden": "true",
    },
  });
  const folderInput = h("input", {
    class: "vh",
    attrs: {
      type: "file",
      webkitdirectory: "",
      tabindex: "-1",
      "aria-hidden": "true",
    },
  });
  const list = h("ul", { attrs: { "aria-label": "Ready to send" } });
  const head = h("div", { class: "list-head" });
  const said = status();
  const send = button(
    "Encrypt and send",
    "main",
    () => {
      void (async () => {
        send.disabled = true;
        const delivery: Delivery = { id: newDeliveryId(), started: false };
        try {
          const check = await humanToken(() => {
            said.textContent = "Checking that you're a person…";
          });
          if (check !== undefined) delivery.check = check;
        } catch (error) {
          draw(problem(codeOf(error)));
          return;
        }
        startSending(api, request, [...items], delivery);
      })();
    },
    icons.arrow(),
    "btn-block send",
  );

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
    filesInput,
    folderInput,
  );

  /** Draws the list, and says what stops sending, else `note`. */
  function draw(note = "") {
    const count = total(items);
    keepUnsent(count > 0);
    fill(
      head,
      h("h2", {}, "Ready to send"),
      h(
        "span",
        {},
        `${plural(count, "file")} · ${size(bytesOf(allFiles(items)))}`,
      ),
    );
    head.hidden = count === 0;
    fill(
      list,
      ...items.map((item, index) =>
        h(
          "li",
          { class: "item" },
          badge(item),
          h(
            "div",
            {},
            h("p", { class: "item-name" }, item.name),
            h("p", { class: "item-meta" }, itemMeta(item)),
          ),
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
    const stop = blocker(request, items);
    said.textContent = stop ?? note;
    send.disabled = count === 0 || stop !== undefined;
    const label = send.firstChild;
    if (label)
      label.textContent =
        count === 0
          ? "Encrypt and send"
          : `Encrypt and send ${plural(count, "file")}`;
  }

  page({
    title: "Send files",
    side: [pqMark(), requestBox(request)],
    main: [
      drop,
      head,
      list,
      said,
      send,
      postQuantum("Folders arrive with their structure. "),
    ],
  });
  draw();
}

function postQuantum(before = ""): HTMLElement {
  return h(
    "p",
    { class: "note" },
    before,
    "Post-quantum encrypted · ",
    h("a", { attrs: { href: "/how" } }, "How it works"),
  );
}

interface Row {
  item: Item;
  state: HTMLElement;
  meta: HTMLElement;
  bar: HTMLElement;
  sent: number;
}

/** The files sent with one press (D54): the first of them to reach the server carries the bot check's
 * token, which works once. */
interface Delivery {
  id: string;
  /** True once a file of it has reached the server: the others need no check. */
  started: boolean;
  check?: string;
}

function startSending(
  api: Api,
  request: OpenedRequest,
  items: Item[],
  delivery: Delivery,
  done = new Set<Picked>(),
): void {
  keepUnsent(true);
  const files = allFiles(items);
  const bodies = new Map(
    files.map((picked) => [picked, bodySize(picked.file.size)]),
  );
  const totalBody = [...bodies.values()].reduce((a, b) => a + b, 0);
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
  const main = page({
    title: "Sending",
    side: [pqMark(), requestBox(request)],
    main: [
      h(
        "section",
        { class: "overall", attrs: { "aria-label": "Progress" } },
        h(
          "div",
          { class: "overall-line" },
          h("h2", {}, `Sending ${plural(files.length, "file")}`),
          percent,
        ),
        h("div", { class: "bar" }, overallBar),
        overallMeta,
        h(
          "p",
          { class: "keep-open" },
          "Files are encrypted on this device before they leave it. Keep this page open until it says Sent.",
        ),
      ),
      h(
        "ul",
        { class: "rows", attrs: { "aria-label": "Files" } },
        ...rows.map((row) =>
          h(
            "li",
            { class: "item" },
            badge(row.item),
            h(
              "div",
              {},
              h("p", { class: "item-name" }, row.item.name),
              row.meta,
            ),
            row.state,
            h("div", { class: "bar" }, row.bar),
          ),
        ),
      ),
      h(
        "p",
        { class: "note" },
        button("Stop sending", "text", () => {
          stop.abort();
        }),
      ),
    ],
  });

  const started = Date.now();
  let uploadedBefore = [...done].reduce(
    (sum, picked) => sum + (bodies.get(picked) ?? 0),
    0,
  );
  const show = (
    row: Row,
    current: Picked | undefined,
    progress: SendProgress | undefined,
  ) => {
    const rowTotal = row.item.files.reduce(
      (sum, picked) => sum + (bodies.get(picked) ?? 0),
      0,
    );
    const rowDone = row.item.files
      .filter((picked) => done.has(picked))
      .reduce((sum, picked) => sum + (bodies.get(picked) ?? 0), 0);
    const pct = Math.floor(
      (100 * (rowDone + (progress?.uploaded ?? 0))) / Math.max(1, rowTotal),
    );
    if (row.sent === row.item.files.length) {
      row.state.className = "state state-go is-done";
      row.state.textContent = "Sent";
      row.bar.className = "is-go";
      row.bar.style.width = "100%";
    } else if (current && progress) {
      // Each part is encrypted on this device just before it is sent, so one state covers both.
      row.state.className = "state state-go";
      row.state.textContent = `Sending ${String(pct)}%`;
      row.bar.className = "is-go";
      row.bar.style.width = `${String(pct)}%`;
    }
    if (row.item.kind === "folder")
      row.meta.textContent = `Folder · ${String(row.sent)} of ${plural(row.item.files.length, "file")} sent · ${size(bytesOf(row.item.files))}`;
    const uploaded = uploadedBefore + (progress?.uploaded ?? 0);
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
  for (const row of rows) show(row, undefined, undefined);

  void (async () => {
    try {
      for (const row of rows)
        for (const picked of row.item.files) {
          if (done.has(picked)) continue;
          const file = {
            name: picked.file.name,
            type: typeOf(picked.file),
            size: picked.file.size,
            stream: () => picked.file.stream(),
          };
          const { check } = delivery;
          delete delivery.check;
          await sendFile(api, request, file, {
            deliveryId: delivery.id,
            ...(!delivery.started && check !== undefined && { check }),
            path: picked.path,
            signal: stop.signal,
            onProgress: (progress) => {
              delivery.started = true;
              show(row, picked, progress);
            },
          });
          done.add(picked);
          row.sent++;
          uploadedBefore += bodies.get(picked) ?? 0;
          show(row, undefined, undefined);
        }
    } catch (error) {
      const code = codeOf(error);
      const said = h(
        "p",
        { class: "sent-text" },
        `${code === "stopped" ? "" : problem(code) + " "}${String(done.size)} of ${plural(files.length, "file")} were sent.`,
      );
      fill(
        main,
        h(
          "h2",
          { class: "sent-title" },
          code === "stopped" ? "Stopped." : "Sending stopped.",
        ),
        said,
        h(
          "div",
          { class: "card-actions more" },
          button(
            "Encrypt and send the rest",
            "main",
            () => {
              void (async () => {
                if (!delivery.started)
                  try {
                    const check = await humanToken(() => {
                      said.textContent = "Checking that you're a person…";
                    });
                    if (check !== undefined) delivery.check = check;
                  } catch (failure) {
                    said.textContent = problem(codeOf(failure));
                    return;
                  }
                startSending(api, request, items, delivery, done);
              })();
            },
            icons.arrow(),
          ),
          button("Start over", "quiet", () => {
            void refreshed(api, request).then((fresh) => {
              choose(api, fresh);
            });
          }),
        ),
      );
      return;
    }
    sent(api, request, items);
  })();
}

/** The request again, with what is left of its limits. */
async function refreshed(
  api: Api,
  request: OpenedRequest,
): Promise<OpenedRequest> {
  try {
    const key = rememberedLinkKey(request.requestId);
    if (key === undefined) return request;
    const bytes = fromBase64url(key, 32);
    try {
      return await openRequest(api, request.requestId, bytes);
    } finally {
      bytes.fill(0);
    }
  } catch {
    return request;
  }
}

function sent(api: Api, request: OpenedRequest, items: Item[]): void {
  keepUnsent(false);
  const files = allFiles(items);
  page({
    title: "Sent",
    side: [pqMark(), requestBox(request)],
    main: [
      h("div", { class: "sent-mark", attrs: { "aria-hidden": "true" } }),
      h("h2", { class: "sent-title" }, "Sent."),
      h(
        "p",
        { class: "sent-text" },
        `${plural(files.length, "file")}, ${size(bytesOf(files))}. Only the person who asked can open them.`,
      ),
      h(
        "ul",
        { class: "rows", attrs: { "aria-label": "Sent" } },
        ...items.map((item) =>
          h(
            "li",
            { class: "item" },
            badge(item),
            h(
              "div",
              {},
              h("p", { class: "item-name" }, item.name),
              h("p", { class: "item-meta" }, itemMeta(item)),
            ),
            h("span", { class: "state state-go is-done" }, "Sent"),
          ),
        ),
      ),
      button(
        "Send more files",
        "quiet",
        () => {
          void refreshed(api, request).then((fresh) => {
            choose(api, fresh);
          });
        },
        icons.plus(),
        "more",
      ),
      h("p", { class: "note" }, "You can close this page."),
    ],
  });
}
