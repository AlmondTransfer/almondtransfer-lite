// Screen 3 (PRODUCT.md): the requester's inbox. One row per sending: one file by its name, several as one
// .zip made on this device with their folders. Names are decrypted here and shown as text only.
import {
  closeRequest,
  deleteRequest,
  listFiles,
  openRequest,
  privateLink,
  readPrivateFragment,
  removeFiles,
  requestLink,
  type Api,
  type Received,
  type ReceivedFile,
} from "@almondtransfer-lite/client";
import { requesterKeys } from "@almondtransfer-lite/crypto";
import { append, h, fill, icons, type Child } from "./dom.ts";
import { askFirst, button, copy, page, status } from "./layout.ts";
import { safeName } from "./names.ts";
import { askForPassword } from "./password.ts";
import { bytesIn, insideList, rootWith, saveFiles } from "./received.ts";
import { clearOldSaves } from "./save.ts";
import {
  encodeSecret,
  inboxes,
  savedRoot,
  secretOf,
  type SavedInbox,
} from "./store.ts";
import {
  codeOf,
  plural,
  problem,
  size,
  timeLeft,
  typeLabel,
  when,
} from "./words.ts";

const GiB = 1024 ** 3;
const DAY = 86_400_000;

export async function inboxPage(
  api: Api,
  id: string,
  fragment: string,
): Promise<void> {
  let inbox = inboxes.find(id);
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
      "Open it with your inbox link. If you emailed or saved it, search your mail or files for \u201cMy inbox link\u201d.",
    );
    return;
  }
  // With a password, any browser but the one that asked keeps only the secret: it asks each time.
  const saved = inbox;
  const root =
    savedRoot(inbox) ??
    (await askForPassword(
      {
        id: "inbox-password",
        title: "Enter your inbox password",
        eyebrow: "Your inbox",
        about:
          "This inbox was made with a password. It is needed on every device except the one that made it.",
        button: "Open inbox",
      },
      async (password) => {
        const secret = secretOf(saved);
        try {
          return await rootWith(api, id, secret, password);
        } finally {
          secret.fill(0);
        }
      },
      (code) => ended(id, code),
    ));
  if (!root) return;
  if (fresh) await describe(api, inbox, root);
  void clearOldSaves();
  await show(api, inbox, root, fresh);
}

/** Says so and forgets the inbox if the server says it has ended or is gone. */
function ended(id: string, code: string): boolean {
  if (code !== "expired" && code !== "not-found") return false;
  inboxes.forget(id);
  notice(
    code === "expired" ? "This request has ended" : "This inbox is gone",
    code === "expired"
      ? "Its files have been deleted."
      : "It was deleted or taken down, or the link is wrong.",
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
        h("a", { attrs: { href: "/ask" } }, "Ask for files"),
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
      bytes: bytesIn(group),
      // A request's files always have a limit; only a share's may have none.
      downloadsLeft: Math.min(
        ...group.map((file) => file.downloadsLeft ?? Infinity),
      ),
    }))
    .sort((a, b) => b.arrivedAt - a.arrivedAt);
}

/** Folders first, then by name. */
const order = (file: ReceivedFile) => `${file.card.path}/${file.card.name}`;

/** Shows the inbox. One this browser has not saved is saved, without its root, once its files are listed. */
async function show(
  api: Api,
  inbox: SavedInbox,
  root: Uint8Array,
  unsaved: boolean,
): Promise<void> {
  const shareButton = button(
    "Copy link to share",
    "dark",
    () => {
      const { linkKey, ownerToken } = requesterKeys(root);
      ownerToken.fill(0);
      const link = requestLink(location.origin, inbox.id, linkKey);
      linkKey.fill(0);
      void copy(link, shareButton);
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
  const notes = new Map<string, Child[]>();
  const lines = new Map<string, HTMLElement>();
  const tell = (sending: Sending, ...said: Child[]) => {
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
      received = await listFiles(api, inbox.id, root);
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
    if (received.share) {
      notice("This isn't an inbox link", problem("bad-link"));
      return;
    }
    if (unsaved) {
      unsaved = false;
      inboxes.save(inbox);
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
    const bytes = bytesIn(received.files);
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
    const common = {
      look: "faint" as const,
      no: "Cancel",
      failed: (error: unknown) => {
        said.textContent = problem(codeOf(error));
      },
      asking,
      answered,
    };
    fill(
      danger,
      open &&
        askFirst({
          ...common,
          label: "Stop accepting files",
          question:
            "Stop accepting files? Nobody will be able to send you more.",
          yes: "Stop",
          act: async () => {
            await closeRequest(api, inbox.id, root);
            await load();
          },
        }),
      askFirst({
        ...common,
        label: "Delete everything now",
        question: "Delete every file now? This can't be undone.",
        yes: "Delete everything",
        stop: true,
        act: async () => {
          await deleteRequest(api, inbox.id, root);
          inboxes.forget(inbox.id);
          notice(
            "Everything is deleted",
            "The files are deleted, and the link no longer works.",
          );
        },
      }),
    );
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
    const remove = askFirst({
      look: "text",
      label: "Delete",
      yes: one
        ? "Delete this file"
        : `Delete these ${String(sending.files.length)} files`,
      no: "Keep",
      stop: true,
      act: async () => {
        await removeFiles(
          api,
          inbox.id,
          root,
          sending.files.map((file) => file.fileId),
        );
        await load();
      },
      failed: (error) => {
        tell(sending, problem(codeOf(error)));
      },
      asking,
      answered,
    });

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
      !one && insideList(sending.files),
    );
  }

  async function save(
    sending: Sending,
    one: ReceivedFile | undefined,
    from: HTMLButtonElement,
  ) {
    busy++;
    from.disabled = true;
    const zip = `${safeName(inbox.name || "files")} ${stamp(sending.arrivedAt)}.zip`;
    try {
      await saveFiles(
        api,
        root,
        one ? [one] : sending.files,
        zip,
        (...said) => {
          tell(sending, ...said);
        },
      );
    } finally {
      busy--;
      from.disabled = false;
      void load();
    }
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

/** Said on every sending: the app cannot know who sent it (THREAT-MODEL.md, "Limits"). */
const unverified = () =>
  h(
    "span",
    { class: "unverified", attrs: { tabindex: "0" } },
    "Unverified",
    h(
      "span",
      { class: "tip" },
      "Anyone with your link can send files, so only open what you were expecting.",
    ),
  );

/** A date and time for a .zip's name, safe on every system: 2026-12-18 10.42 */
function stamp(at: number): string {
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${String(d.getFullYear())}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}`;
}
