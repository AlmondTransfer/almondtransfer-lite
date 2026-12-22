// What someone shared, on the browser that shared it (D71): the link again, how often each file was
// downloaded, and deleting. The manage token that deletes is kept in this browser only (store.ts).
import {
  deleteShare,
  listFiles,
  removeShared,
  shareLink,
  type Api,
  type Received,
} from "@almondtransfer-lite/client";
import { fromBase64url } from "@almondtransfer-lite/crypto";
import { h, fill, icons } from "./dom.ts";
import { askFirst, button, copy, page, status } from "./layout.ts";
import { filesLine, groupMeta, groupsOf } from "./shared.ts";
import { savedRoot, secretOf, shares } from "./store.ts";
import { itemRow } from "./upload.ts";
import { codeOf, problem, timeLeft } from "./words.ts";

export async function managePage(api: Api, id: string): Promise<void> {
  const share = shares.find(id);
  const root = share && savedRoot(share);
  if (!share || !root) {
    notice(
      "These files aren't saved in this browser",
      "Only the browser that shared them can delete them. They are deleted when their link ends.",
    );
    return;
  }
  const manageToken = fromBase64url(share.manageToken, 32);
  const copyButton = button(
    "Copy link",
    "dark",
    () => {
      const secret = secretOf(share);
      const link = shareLink(
        location.origin,
        id,
        secret,
        share.password === true,
      );
      secret.fill(0);
      void copy(link, copyButton);
    },
    icons.copy(),
  );
  const statusLine = h("div", { class: "status" });
  const line = h("span", {});
  const list = h("ul", { attrs: { "aria-label": "Shared" } });
  const said = status();
  const failed = (error: unknown) => {
    said.textContent = problem(codeOf(error));
  };
  const gone = (title: string, sentence: string) => {
    shares.forget(id);
    notice(title, sentence);
  };
  const name = share.name || "Your shared files";
  page({
    title: name,
    side: [
      h("p", { class: "eyebrow" }, "Shared by you"),
      h("h1", { class: "title" }, name),
      statusLine,
    ],
    extra: [
      h("div", { class: "side-buttons" }, copyButton),
      h(
        "p",
        { class: "side-hint" },
        share.password
          ? "Anyone with this link and the password can open the files."
          : "Anyone with this link can open the files.",
      ),
      h(
        "div",
        { class: "side-danger" },
        askFirst({
          look: "faint",
          label: "Delete everything now",
          question: "Delete every file now? This can't be undone.",
          yes: "Delete everything",
          no: "Cancel",
          stop: true,
          act: async () => {
            await deleteShare(api, id, manageToken);
            gone(
              "Everything is deleted",
              "The files are deleted, and the link no longer works.",
            );
          },
          failed,
        }),
      ),
    ],
    main: [
      h("div", { class: "list-head first" }, h("h2", {}, "Shared"), line),
      list,
      said,
      h(
        "p",
        { class: "note" },
        "Files are deleted when the link ends, or sooner if you delete them here.",
      ),
    ],
  });

  async function load(): Promise<void> {
    let received: Received;
    try {
      received = await listFiles(api, id, root as Uint8Array);
    } catch (error) {
      const code = codeOf(error);
      if (code === "expired" || code === "not-found")
        gone(
          code === "expired" ? "This link has ended" : "These files are gone",
          code === "expired"
            ? "The files have been deleted."
            : "They were deleted or taken down.",
        );
      else failed(error);
      return;
    }
    const { files } = received;
    line.textContent = filesLine(files);
    fill(
      statusLine,
      h(
        "p",
        {},
        h("span", { class: "status-live" }, "Link works"),
        ` · ${timeLeft(received.expiresAt - Date.now())} more`,
      ),
      h("p", {}, filesLine(files)),
    );
    fill(
      list,
      ...groupsOf(files).map((group) => {
        const times = Math.max(...group.files.map((file) => file.downloads));
        return itemRow(
          group.kind,
          group.name,
          `${groupMeta(group)} · ${times === 0 ? "not downloaded yet" : `downloaded ${times === 1 ? "once" : `${String(times)} times`}`}`,
          askFirst({
            look: "text",
            label: "Delete",
            yes: group.kind === "file" ? "Delete this file" : "Delete folder",
            no: "Keep",
            stop: true,
            act: async () => {
              await removeShared(
                api,
                id,
                manageToken,
                group.files.map((file) => file.fileId),
              );
              await load();
            },
            failed,
          }),
        );
      }),
      files.length === 0 &&
        h("li", { class: "empty" }, "You deleted all of these files."),
    );
  }
  await load();
}

function notice(title: string, sentence: string): void {
  page({
    title,
    side: [
      h("p", { class: "eyebrow" }, "Shared by you"),
      h("h1", { class: "title" }, title),
    ],
    main: [
      h("p", { class: "sent-text" }, sentence),
      h(
        "p",
        { class: "note" },
        h("a", { attrs: { href: "/" } }, "Share files"),
      ),
    ],
  });
}
