// What a share's link opens (D71; FORMAT.md section 1b): the files, for whoever has the link, and the
// password if there is one. It can download them and nothing else. Their names, and the share's name and
// message, come from a stranger: they are shown as text only.
import {
  listFiles,
  openRequest,
  readPrivateFragment,
  type Api,
  type Received,
  type ReceivedFile,
} from "@almondtransfer-lite/client";
import { requesterKeys, type Note } from "@almondtransfer-lite/crypto";
import { h, fill, icons, type Child } from "./dom.ts";
import { button, page, pqMark } from "./layout.ts";
import { safeName } from "./names.ts";
import { askForPassword } from "./password.ts";
import {
  bytesIn,
  insideList,
  phoneNote,
  rootWith,
  saveFiles,
  treeOf,
} from "./received.ts";
import { clearOldSaves } from "./save.ts";
import { rememberedLinkKey, rememberLinkKey } from "./store.ts";
import { itemRow } from "./upload.ts";
import { codeOf, plural, problem, size, timeLeft } from "./words.ts";

export async function sharedPage(
  api: Api,
  id: string,
  fragment: string,
): Promise<void> {
  if (fragment !== "") rememberLinkKey(id, fragment); // for a reload, in this tab only
  let link: ReturnType<typeof readPrivateFragment>;
  try {
    link = readPrivateFragment(fragment || (rememberedLinkKey(id) ?? ""));
  } catch {
    notice("This link is incomplete", problem("bad-link"));
    return;
  }
  /** Says so if the server says the share is over. */
  const over = (code: string) => {
    if (code !== "expired" && code !== "not-found") return false;
    notice(
      code === "expired" ? "This link has ended" : "These files are gone",
      code === "expired"
        ? "Its files have been deleted. Ask for a new link."
        : "They were deleted or taken down, or the link is wrong.",
    );
    return true;
  };
  const root = link.password
    ? await askForPassword(
        {
          id: "share-password",
          title: "Enter the password",
          eyebrow: "Shared files",
          about:
            "These files were shared with a password. The person who gave you the link has it.",
          button: "Open files",
        },
        (password) => rootWith(api, id, link.secret, password),
        over,
      )
    : link.secret.slice();
  link.secret.fill(0);
  if (!root) return;
  let received: Received;
  let note: Note;
  try {
    received = await listFiles(api, id, root);
    note = await noteOf(api, id, root);
  } catch (error) {
    const code = codeOf(error);
    if (!over(code)) notice("This link doesn't work", problem(code));
    return;
  }
  if (!received.share) {
    // Someone's own inbox: its link is never for others, and opens on its own page.
    root.fill(0);
    notice("This link doesn't work", problem("bad-link"));
    return;
  }
  void clearOldSaves();
  show(api, id, root, note, received);
}

async function noteOf(api: Api, id: string, root: Uint8Array): Promise<Note> {
  const { linkKey, ownerToken } = requesterKeys(root);
  ownerToken.fill(0);
  try {
    const opened = await openRequest(api, id, linkKey);
    opened.uploadKey.fill(0);
    return opened.note;
  } finally {
    linkKey.fill(0);
  }
}

function notice(title: string, sentence: string): void {
  page({
    title,
    side: [
      h("p", { class: "eyebrow" }, "Shared files"),
      h("h1", { class: "title" }, title),
    ],
    main: [h("p", { class: "sent-text" }, sentence)],
  });
}

/** One row: a file on its own, or a folder with everything in it. */
export interface Group {
  kind: "file" | "folder";
  /** As it will be saved, so a name cannot pass for another here (names.ts). */
  name: string;
  files: ReceivedFile[];
}

/** The rows of a share: its folders, then its loose files, each by name. */
export function groupsOf(files: readonly ReceivedFile[]): Group[] {
  const top = treeOf(files);
  const byName = (a: Group, b: Group) => a.name.localeCompare(b.name);
  return [
    ...[...top.folders.keys()]
      .map((folder): Group => ({
        kind: "folder",
        name: safeName(folder),
        files: files.filter(
          ({ card }) => card.path.split("/", 1)[0] === folder,
        ),
      }))
      .sort(byName),
    ...top.files
      .map((file): Group => ({
        kind: "file",
        name: safeName(file.card.name),
        files: [file],
      }))
      .sort(byName),
  ];
}

export const groupMeta = ({ kind, files }: Group) =>
  kind === "file"
    ? size(bytesIn(files))
    : `Folder · ${plural(files.length, "file")} · ${size(bytesIn(files))}`;

/** Files as one line: "14 files · 40 MB". */
export const filesLine = (files: readonly ReceivedFile[]) =>
  `${plural(files.length, "file")} · ${size(bytesIn(files))}`;

function show(
  api: Api,
  id: string,
  root: Uint8Array,
  note: Note,
  first: Received,
): void {
  const files = first.files;
  /** Each file as the server last listed it: gone, or with fewer downloads left. */
  let now = new Map(files.map((file) => [file.fileId, file]));
  const redraw: (() => void)[] = [];

  /** A download of these files: its button, a line for what is left of them, and one for how it goes. */
  function download(
    wanted: readonly ReceivedFile[],
    from: HTMLButtonElement,
    zipName: string,
  ) {
    const left = h("span", {});
    const progress = h("div", {
      class: "dlv-progress",
      attrs: { role: "status" },
    });
    let busy = false;
    const draw = () => {
      const listed = wanted.map((file) => now.get(file.fileId));
      const most = Math.min(
        ...listed.map((file) =>
          file === undefined ? 0 : (file.downloadsLeft ?? Infinity),
        ),
      );
      left.textContent = listed.includes(undefined)
        ? " · deleted"
        : most === 0
          ? " · no downloads left"
          : most === Infinity
            ? ""
            : ` · ${plural(most, "download")} left`;
      from.disabled = busy || most === 0;
    };
    redraw.push(draw);
    draw();
    from.addEventListener("click", () => {
      void (async () => {
        busy = true;
        draw();
        try {
          await saveFiles(api, root, wanted, zipName, (...said: Child[]) => {
            fill(progress, ...said);
          });
        } finally {
          busy = false;
          await refresh();
        }
      })();
    });
    return { left, progress };
  }

  async function refresh() {
    try {
      const again = await listFiles(api, id, root);
      now = new Map(again.files.map((file) => [file.fileId, file]));
    } catch (error) {
      const code = codeOf(error);
      if (code === "expired" || code === "not-found") now = new Map();
      // Otherwise the server cannot be reached: what it last said stands.
    }
    for (const draw of redraw) draw();
  }

  const none = () => undefined;
  const all = button(
    files.length === 1 ? "Download" : "Download all",
    "main",
    none,
    icons.download(),
    "btn-block send",
  );
  const everything = download(
    files,
    all,
    `${safeName(note.name || "Shared files")}.zip`,
  );
  const groups = groupsOf(files);
  const folders = groups.some(({ kind }) => kind === "folder");
  const row = (group: Group) => {
    const meta = h("p", { class: "item-meta" }, groupMeta(group));
    if (groups.length === 1) {
      // The main button does the same.
      meta.append(everything.left);
      return itemRow(group.kind, group.name, meta);
    }
    const get = h(
      "button",
      {
        class: "text-btn",
        attrs: { type: "button", "aria-label": `Download ${group.name}` },
      },
      "Download",
    );
    const { left, progress } = download(group.files, get, `${group.name}.zip`);
    meta.append(left);
    return itemRow(group.kind, group.name, meta, get, progress);
  };

  page({
    title: "Files for you",
    side: [
      pqMark(),
      h(
        "section",
        { class: "request", attrs: { "aria-label": "What was shared" } },
        h("span", { class: "request-tag" }, "Shared files"),
        h("h1", { class: "title" }, note.name || "Files shared with you"),
        note.message && h("p", { class: "request-msg" }, note.message),
        h(
          "p",
          { class: "request-limits" },
          `${filesLine(files)} · deleted in ${timeLeft(first.expiresAt - Date.now())}`,
        ),
        h(
          "p",
          { class: "request-warn" },
          "This was written by the person who gave you the link. We don't know who they are and we can't check the files, so only open what you were expecting. ",
          h("a", { attrs: { href: `/report#s/${id}` } }, "Report these files"),
        ),
      ),
    ],
    main: [
      h(
        "div",
        { class: "list-head first" },
        h("h2", {}, "Files for you"),
        h("span", {}, filesLine(files)),
      ),
      h(
        "ul",
        { class: "shared", attrs: { "aria-label": "Files" } },
        ...groups.map(row),
      ),
      first.failed > 0 &&
        h(
          "p",
          { class: "note" },
          `${plural(first.failed, "file")} failed its check and ${first.failed === 1 ? "is" : "are"} not shown.`,
        ),
      folders && insideList(files),
      phoneNote(files),
      files.length > 0
        ? all
        : h("p", { class: "sent-text" }, "There are no files here any more."),
      h(
        "p",
        { class: "under-btn" },
        files.length > 1 &&
          `One .zip file${folders ? ", with its folders" : ""}`,
        groups.length > 1 && everything.left,
      ),
      everything.progress,
      h(
        "p",
        { class: "note" },
        "Files are decrypted on this device as you download them. ",
        h("a", { attrs: { href: "/how" } }, "How it works"),
      ),
    ],
  });
}
