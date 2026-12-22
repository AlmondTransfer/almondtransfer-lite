// Screen 3 (PRODUCT.md): the requester's inbox. One row per sending: one file by its name, several as one
// .zip made on this device with their folders. Names are decrypted here and shown as text only.
import {
  ClientError,
  closeRequest,
  deleteRequest,
  downloadFile,
  listFiles,
  openRequest,
  privateLink,
  readPrivateFragment,
  removeFiles,
  requestLink,
  zipStream,
  type Api,
  type Received,
  type ReceivedFile,
} from "@almondtransfer-lite/client";
import { passwordRoot, requesterKeys } from "@almondtransfer-lite/crypto";
import { codeOf } from "./ask.ts";
import { safeName, zipPaths } from "./names.ts";
import { append, h, fill, icons } from "./dom.ts";
import { button, copy, page, passwordField, status } from "./layout.ts";
import { holdPage } from "./leave.ts";
import { clearOldSaves, startSaving } from "./save.ts";
import {
  encodeSecret,
  forgetInbox,
  saveInbox,
  savedInbox,
  savedRoot,
  secretOf,
  type SavedInbox,
} from "./store.ts";
import { plural, problem, size, timeLeft, when } from "./words.ts";

const GiB = 1024 ** 3;
const DAY = 86_400_000;

export async function inboxPage(
  api: Api,
  id: string,
  fragment: string,
): Promise<void> {
  let inbox = savedInbox(id);
  let fresh = false;
  if (fragment !== "") {
    let link: ReturnType<typeof readPrivateFragment>;
    try {
      link = readPrivateFragment(fragment);
    } catch {
      notice("This link is incomplete", problem("bad-link"));
      return;
    }
    // The link given is tried instead of what this browser saved, and takes its place only once it has
    // opened the inbox: anyone with the request link knows the inbox's address, and could add a secret
    // of their own to it.
    if (inbox?.secret !== encodeSecret(link.secret)) {
      inbox = {
        id,
        secret: encodeSecret(link.secret),
        ...(link.password && { password: true }),
        name: "",
        createdAt: Date.now(),
        expiresAt: Date.now(),
        keepFor: 3 * DAY,
        maxFiles: 0,
        maxBytes: 0,
      };
      fresh = true;
    }
    link.secret.fill(0);
  }
  if (!inbox) {
    notice(
      "This inbox isn't saved in this browser",
      "Open it with your inbox link.",
    );
    return;
  }
  // With a password, any browser but the one that asked keeps only the secret: it asks each time.
  const root = savedRoot(inbox) ?? (await askPassword(api, inbox));
  if (!root) return;
  if (fresh) await describe(api, inbox, root);
  void clearOldSaves();
  await show(api, inbox, root, fresh);
}

/** Asks for the inbox's password until it opens the inbox. The root made with it, or none if it ended. */
function askPassword(
  api: Api,
  inbox: SavedInbox,
): Promise<Uint8Array | undefined> {
  return new Promise((resolve) => {
    const input = h("input", {
      class: "input",
      attrs: { id: "inbox-password", type: "password" },
    });
    const said = h("p", { class: "note", attrs: { role: "status" } });
    const open = button(
      "Open inbox",
      "main",
      () => {
        form.requestSubmit();
      },
      icons.arrow(),
      "btn-block",
    );
    open.type = "submit";
    const tryIt = async () => {
      if (input.value === "") {
        said.className = "pw-warn";
        said.textContent = "Enter the password.";
        input.focus();
        return;
      }
      open.disabled = true;
      said.className = "note";
      said.textContent = "Opening…";
      const secret = secretOf(inbox);
      const root = await passwordRoot(secret, input.value);
      secret.fill(0);
      try {
        await listFiles(api, inbox.id, root);
        resolve(root);
      } catch (error) {
        root.fill(0);
        const code = codeOf(error);
        if (ended(inbox.id, code)) {
          resolve(undefined);
          return;
        }
        open.disabled = false;
        said.className = "pw-warn";
        said.textContent =
          code === "forbidden"
            ? "That password isn't right. Check it and try again."
            : problem(code);
        input.select();
      }
    };
    const form = h(
      "form",
      {
        class: "pw",
        on: {
          submit: (event) => {
            event.preventDefault();
            void tryIt();
          },
        },
      },
      h(
        "p",
        { class: "sent-text" },
        "This inbox was made with a password. It is needed on every device except the one that made it.",
      ),
      h(
        "div",
        {},
        h("label", { class: "label", attrs: { for: input.id } }, "Password"),
        passwordField(input, false),
      ),
      open,
      said,
      h("p", { class: "note" }, "Nobody can reset it, not even us."),
    );
    page({
      title: "Enter your inbox password",
      side: [
        h("p", { class: "eyebrow" }, "Your inbox"),
        h("h1", { class: "title" }, "Enter your inbox password"),
      ],
      main: [form],
    });
    input.focus();
  });
}

/** Says so and forgets the inbox if the server says it has ended or is gone. */
function ended(id: string, code: string): boolean {
  if (code !== "expired" && code !== "not-found") return false;
  forgetInbox(id);
  notice(
    code === "expired" ? "This request has ended" : "This inbox is gone",
    code === "expired"
      ? "Its files have been deleted."
      : "Its files have been deleted, or the link is wrong.",
  );
  return true;
}

/** What a new browser can learn about an inbox: the request's name and limits. */
async function describe(
  api: Api,
  inbox: SavedInbox,
  root: Uint8Array,
): Promise<void> {
  const { linkKey, ownerToken } = requesterKeys(root);
  ownerToken.fill(0);
  try {
    const request = await openRequest(api, inbox.id, linkKey);
    request.uploadKey.fill(0);
    Object.assign(inbox, {
      name: request.note.name,
      expiresAt: request.expiresAt,
      maxFiles: request.limits.maxFiles,
      maxBytes: request.limits.maxBytes,
    });
  } catch {
    // The link has stopped: the files can still be listed, without the request's name.
  } finally {
    linkKey.fill(0);
  }
}

function notice(title: string, sentence: string): void {
  page({
    title,
    side: [
      h("p", { class: "eyebrow" }, "Your inbox"),
      h("h1", { class: "title" }, title),
    ],
    main: [
      h("p", { class: "sent-text" }, sentence),
      h(
        "p",
        { class: "note" },
        h("a", { attrs: { href: "/" } }, "Ask for files"),
      ),
    ],
  });
}

/** One sending: the files sent with one press. */
interface Sending {
  files: ReceivedFile[];
  arrivedAt: number;
  expiresAt: number;
  bytes: number;
  downloadsLeft: number;
}

function sendings(files: readonly ReceivedFile[]): Sending[] {
  const groups = new Map<string, ReceivedFile[]>();
  for (const file of files)
    groups.set(file.deliveryId, [...(groups.get(file.deliveryId) ?? []), file]);
  return [...groups.values()]
    .map((group) => ({
      files: group.sort((a, b) => order(a).localeCompare(order(b))),
      arrivedAt: Math.max(...group.map((file) => file.arrivedAt)),
      expiresAt: Math.min(...group.map((file) => file.expiresAt)),
      bytes: group.reduce((sum, file) => sum + file.card.size, 0),
      // A request's files always have a limit; only a share's may have none.
      downloadsLeft: Math.min(
        ...group.map((file) => file.downloadsLeft ?? Infinity),
      ),
    }))
    .sort((a, b) => b.arrivedAt - a.arrivedAt);
}

/** Folders first, then by name. */
const order = (file: ReceivedFile) => `${file.card.path}/${file.card.name}`;

const typeLabel = (name: string) =>
  /\.([A-Za-z0-9]{1,4})$/.exec(name)?.[1]?.toUpperCase() ?? "FILE";

/** Shows the inbox. One this browser has not saved is saved, without its root, once its files are listed. */
async function show(
  api: Api,
  inbox: SavedInbox,
  root: Uint8Array,
  unsaved: boolean,
): Promise<void> {
  const withRoot = <T>(run: (root: Uint8Array) => Promise<T>) => run(root);
  const shareButton = button(
    "Copy link to share",
    "dark",
    () => {
      void withRoot(async (key) => {
        const { linkKey, ownerToken } = requesterKeys(key);
        ownerToken.fill(0);
        const link = requestLink(location.origin, inbox.id, linkKey);
        linkKey.fill(0);
        await copy(link, shareButton);
      });
    },
    icons.copy(),
  );
  const inboxButton = button(
    "Copy inbox link",
    "dark",
    () => {
      const secret = secretOf(inbox);
      const link = privateLink(
        location.origin,
        inbox.id,
        secret,
        inbox.password === true,
      );
      secret.fill(0);
      void copy(link, inboxButton);
    },
    icons.copy(),
  );
  const statusLine = h("div", { class: "status" });
  const danger = h("div", { class: "side-danger" });
  const said = status();
  const list = h("ul", { attrs: { "aria-label": "Received" } });
  const keepNote = h("p", { class: "note" });
  let busy = 0;
  // Questions waiting for an answer. Drawing the list again would close them, so it waits for them.
  const asking = new Set<HTMLElement>();
  let behind = false;
  const answered = (box: HTMLElement) => {
    if (asking.delete(box) && asking.size === 0 && behind) void load();
  };
  // What each sending's line last said, kept when the list is drawn again.
  const notes = new Map<string, (string | Node)[]>();
  const lines = new Map<string, HTMLElement>();
  const failed = (code: string) =>
    h("span", { class: "dl-error" }, problem(code));
  const tell = (sending: Sending, ...said: (string | Node)[]) => {
    const id = sending.files[0]?.deliveryId ?? "";
    notes.set(id, said);
    const line = lines.get(id);
    if (line) fill(line, ...said);
  };

  const main = page({
    title: inbox.name || "Your inbox",
    side: [
      h("p", { class: "eyebrow" }, "Your inbox"),
      h("h1", { class: "title" }, inbox.name || "Your inbox"),
      statusLine,
    ],
    extra: [
      h("div", { class: "side-buttons" }, shareButton, inboxButton),
      h(
        "p",
        { class: "side-hint" },
        "The inbox link opens this page on another device. Don't share it.",
      ),
      danger,
    ],
    main: [
      h(
        "div",
        { class: "list-head first" },
        h("h2", {}, "Received"),
        h("span", {}, "Newest first"),
      ),
      list,
      said,
      keepNote,
    ],
  });

  async function load(): Promise<void> {
    let received: Received;
    try {
      received = await withRoot((key) => listFiles(api, inbox.id, key));
    } catch (error) {
      const code = codeOf(error);
      if (ended(inbox.id, code)) return;
      if (code === "forbidden") {
        notice(
          "This inbox link doesn't work",
          "Check that you have the whole link.",
        );
        return;
      }
      said.textContent = problem(code);
      return;
    }
    if (unsaved) {
      unsaved = false;
      saveInbox(inbox);
    }
    for (const box of asking) if (!box.isConnected) asking.delete(box);
    behind = asking.size > 0;
    if (behind) return;
    const first = received.files[0];
    const keep = first ? first.expiresAt - first.arrivedAt : inbox.keepFor;
    keepNote.textContent = `Files are deleted ${timeLeft(keep)} after they arrive, or sooner if you delete them. They are decrypted on this device as you download them.`;
    drawStatus(received);
    drawDanger(received);
    const groups = sendings(received.files);
    fill(
      list,
      ...(groups.length === 0
        ? [
            h(
              "li",
              { class: "empty" },
              "Nothing yet. Files show here when they arrive.",
            ),
          ]
        : groups.map(row)),
    );
    said.textContent =
      received.failed > 0
        ? `${plural(received.failed, "file")} failed its check and ${received.failed === 1 ? "is" : "are"} not shown.`
        : "";
  }

  function drawStatus(received: Received) {
    const now = Date.now();
    const link = received.closed
      ? "Not accepting files"
      : now < received.expiresAt
        ? null
        : "The link has stopped";
    const count = received.files.length;
    const bytes = received.files.reduce((sum, file) => sum + file.card.size, 0);
    fill(
      statusLine,
      h(
        "p",
        {},
        link === null
          ? h("span", { class: "status-live" }, "Accepting files")
          : h("span", { class: "status-off" }, link),
        link === null
          ? ` · link works for ${timeLeft(received.expiresAt - now)} more`
          : "",
      ),
      h(
        "p",
        {},
        inbox.maxFiles > 0
          ? `${String(count)} of ${plural(inbox.maxFiles, "file")} · ${size(bytes)} of ${size(inbox.maxBytes)}`
          : `${plural(count, "file")} · ${size(bytes)}`,
      ),
    );
  }

  function drawDanger(received: Received) {
    const open = !received.closed && Date.now() < received.expiresAt;
    fill(
      danger,
      open &&
        confirmButton(
          "Stop accepting files",
          "Stop accepting files? People can't send more.",
          "Stop",
          async () => {
            await withRoot((key) => closeRequest(api, inbox.id, key));
            await load();
          },
        ),
      confirmButton(
        "Delete everything now",
        "Delete every file now? This can't be undone.",
        "Delete everything",
        async () => {
          await withRoot((key) => deleteRequest(api, inbox.id, key));
          forgetInbox(inbox.id);
          notice(
            "Everything is deleted",
            "The files are deleted, and the link no longer works.",
          );
        },
        true,
      ),
    );
  }

  /** A quiet button that asks once more, in place, before acting. */
  function confirmButton(
    label: string,
    question: string,
    yes: string,
    act: () => Promise<void>,
    stop = false,
  ): HTMLElement {
    const box = h("div", { class: "confirm" });
    const reset = () => {
      fill(box, button(label, "faint", ask, undefined, stop ? "is-stop" : ""));
      answered(box);
    };
    const ask = () => {
      asking.add(box);
      fill(
        box,
        h("p", { class: "side-hint" }, question),
        button(
          yes,
          "faint",
          () => {
            asking.delete(box);
            act().catch((error: unknown) => {
              said.textContent = problem(codeOf(error));
              reset();
            });
          },
          undefined,
          stop ? "is-stop" : "",
        ),
        button("Cancel", "faint", reset),
      );
    };
    reset();
    return box;
  }

  function row(sending: Sending): HTMLElement {
    const one = sending.files.length === 1 ? sending.files[0] : undefined;
    const now = Date.now();
    const left = sending.expiresAt - now;
    const meta = h(
      "p",
      { class: "dlv-meta" },
      `${size(sending.bytes)} · arrived ${when(sending.arrivedAt, now)}`,
    );
    const life = h(
      "p",
      { class: "dlv-life" },
      h(
        "span",
        { class: left < DAY ? "soon" : "" },
        `Deleted in ${timeLeft(left)}`,
      ),
      ` · ${sending.downloadsLeft === 0 ? "no downloads left" : plural(sending.downloadsLeft, "download") + " left"}`,
    );
    const progress = h("div", {
      class: "dlv-progress",
      attrs: { role: "status" },
    });
    const id = sending.files[0]?.deliveryId ?? "";
    lines.set(id, progress);
    append(progress, ...(notes.get(id) ?? []));
    const download = button(
      one ? "Download" : "Download all",
      "main",
      () => {
        void save(sending, one, download);
      },
      icons.download(),
      "is-sm",
    );
    download.disabled = sending.downloadsLeft === 0;
    const remove = h("div", { class: "dlv-remove" });
    const resetRemove = () => {
      fill(
        remove,
        h(
          "button",
          {
            class: "text-btn",
            attrs: { type: "button" },
            on: { click: askRemove },
          },
          "Delete",
        ),
      );
      answered(remove);
    };
    const askRemove = () => {
      asking.add(remove);
      fill(
        remove,
        h(
          "button",
          {
            class: "text-btn is-stop",
            attrs: { type: "button" },
            on: {
              click: () => {
                asking.delete(remove);
                void withRoot((key) =>
                  removeFiles(
                    api,
                    inbox.id,
                    key,
                    sending.files.map((file) => file.fileId),
                  ),
                )
                  .then(load)
                  .catch((error: unknown) => {
                    tell(sending, problem(codeOf(error)));
                    resetRemove();
                  });
              },
            },
          },
          one
            ? "Delete this file"
            : `Delete these ${String(sending.files.length)} files`,
        ),
        " ",
        h(
          "button",
          {
            class: "text-btn",
            attrs: { type: "button" },
            on: { click: resetRemove },
          },
          "Keep",
        ),
      );
    };
    resetRemove();

    return h(
      "li",
      { class: "dlv" },
      one
        ? h(
            "span",
            { class: "badge", attrs: { "aria-hidden": "true" } },
            typeLabel(safeName(one.card.name)),
          )
        : h(
            "span",
            { class: "badge is-many", attrs: { "aria-hidden": "true" } },
            h("b", {}, String(sending.files.length)),
            h("span", {}, "files"),
          ),
      h(
        "div",
        {},
        h(
          "p",
          { class: "dlv-title" },
          h(
            "span",
            { class: "dlv-name" },
            // As it will be saved, so a name cannot pass for another here (names.ts).
            one
              ? safeName(one.card.name)
              : plural(sending.files.length, "file"),
          ),
          unverified(),
        ),
        meta,
        life,
        progress,
      ),
      h(
        "div",
        { class: "dlv-act" },
        download,
        !one && h("p", { class: "hint" }, "One .zip file"),
        remove,
      ),
      sending.bytes > GiB &&
        h(
          "p",
          { class: "phone-note" },
          "Large download: a computer works best.",
        ),
      !one && inside(sending.files),
    );
  }

  async function save(
    sending: Sending,
    one: ReceivedFile | undefined,
    from: HTMLButtonElement,
  ) {
    const name = one
      ? safeName(one.card.name)
      : `${safeName(inbox.name || "files")} ${stamp(sending.arrivedAt)}.zip`;
    const total = sending.bytes;
    const paths = zipPaths(sending.files.map((file) => file.card));
    let saving;
    try {
      // First, while the click still counts: Chromium's save dialog needs it.
      saving = await startSaving(name, total + sending.files.length * 1024);
    } catch (error) {
      tell(sending, failed(codeOf(error)));
      return;
    }
    const release = holdPage();
    busy++;
    from.disabled = true;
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
    tell(sending, h("div", { class: "dl" }, percent, bar));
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
        ? counted(await withRoot((key) => downloadFile(api, one, key)))
        : zipStream(
            sending.files.map((file, index) => ({
              path: paths[index] ?? "file",
              size: file.card.size,
              modified: new Date(file.arrivedAt),
              open: async () =>
                counted(await withRoot((key) => downloadFile(api, file, key))),
            })),
          );
      await saving.save(stream);
      tell(
        sending,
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
      tell(
        sending,
        failed(error instanceof ClientError ? error.code : "download-failed"),
      );
    } finally {
      release();
      busy--;
      from.disabled = false;
      void load();
    }
  }

  function inside(files: readonly ReceivedFile[]): HTMLElement {
    const root = treeOf(files);
    const rows: HTMLElement[] = [];
    const walk = (folder: Folder, depth: number) => {
      const indent = `depth-${String(Math.min(depth, 4))}`;
      for (const [name, sub] of [...folder.folders].sort(([a], [b]) =>
        a.localeCompare(b),
      )) {
        if (rows.length >= TREE_ROWS) return;
        rows.push(
          h(
            "li",
            { class: indent },
            h(
              "span",
              { class: "name is-folder" },
              icons.folder(),
              safeName(name),
            ),
            h(
              "span",
              { class: "size" },
              `${plural(sub.count, "file")} · ${size(sub.bytes)}`,
            ),
          ),
        );
        walk(sub, depth + 1);
      }
      for (const file of folder.files) {
        if (rows.length >= TREE_ROWS) return;
        rows.push(
          h(
            "li",
            { class: indent },
            h(
              "span",
              { class: "name" },
              icons.file(),
              safeName(file.card.name),
            ),
            h("span", { class: "size" }, size(file.card.size)),
          ),
        );
      }
    };
    walk(root, 0);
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

  await load();
  // New files show up when the page is looked at again, and every minute while it is.
  const refresh = () => {
    if (
      document.visibilityState === "visible" &&
      busy === 0 &&
      document.body.contains(main)
    )
      void load();
  };
  document.addEventListener("visibilitychange", refresh);
  setInterval(refresh, 60_000);
}

const TREE_ROWS = 200;

/** Said on every sending: the app cannot know who sent it (THREAT-MODEL.md, "Limits"). */
const unverified = () =>
  h(
    "span",
    { class: "unverified", attrs: { tabindex: "0" } },
    "Unverified",
    h(
      "span",
      { class: "tip" },
      "Anyone with your link can send files. Open only what you expect.",
    ),
  );

interface Folder {
  folders: Map<string, Folder>;
  files: ReceivedFile[];
  count: number;
  bytes: number;
}

/** The sending's folders, each with its files and the count and size of everything in it. */
function treeOf(files: readonly ReceivedFile[]): Folder {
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

/** A date and time for a .zip's name, safe on every system: 2026-12-18 10.42 */
function stamp(at: number): string {
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${String(d.getFullYear())}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}`;
}
