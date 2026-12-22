// Screen 2 (PRODUCT.md): send files and folders to a request. Everything sent with one press is one
// sending.
import {
  newDeliveryId,
  openRequest,
  sendFile,
  type Api,
  type OpenedRequest,
} from "@almondtransfer-lite/client";
import { fromBase64url } from "@almondtransfer-lite/crypto";
import { h, icons } from "./dom.ts";
import { armHumanCheck, humanToken } from "./human.ts";
import { button, page, pqMark, status } from "./layout.ts";
import type { Item, Picked } from "./picked.ts";
import { rememberedLinkKey, rememberLinkKey } from "./store.ts";
import {
  allFiles,
  bytesOf,
  doneRows,
  filePicker,
  keepUnsent,
  stoppedPage,
  uploadAll,
} from "./upload.ts";
import { codeOf, plural, problem, size, timeLeft } from "./words.ts";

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
  if (request.share || !request.open) {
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
      "This request was written by the person who sent you the link. We don't know who they are, so only send files to people you trust. ",
      h(
        "a",
        { attrs: { href: `/report#${request.requestId}` } },
        "Report this request",
      ),
    ),
  );
}

/** What stops these files being sent, or undefined. */
function stops(
  request: OpenedRequest,
  files: readonly Picked[],
): string | undefined {
  if (files.length > request.filesLeft)
    return `That is ${plural(files.length, "file")}; this request takes ${plural(request.filesLeft, "more file")}.`;
  if (bytesOf(files) > request.bytesLeft)
    return `That is ${size(bytesOf(files))}; this request takes ${size(request.bytesLeft)} more.`;
  return undefined;
}

function choose(api: Api, request: OpenedRequest): void {
  armHumanCheck();
  const items: Item[] = [];
  const said = status();
  const send = button(
    "Encrypt and send",
    "main",
    () => {
      void (async () => {
        send.disabled = true;
        const delivery: Delivery = { id: newDeliveryId(), started: false };
        try {
          await checkHuman(delivery, said);
        } catch (error) {
          draw(problem(codeOf(error)));
          return;
        }
        await startSending(api, request, [...items], delivery);
      })();
    },
    icons.arrow(),
    "btn-block send",
  );
  const { parts, draw } = filePicker({
    items,
    ready: "Ready to send",
    go: send,
    said,
    stops: (files) => stops(request, files),
  });
  page({
    title: "Send files",
    side: [pqMark(), requestBox(request)],
    main: [
      ...parts,
      said,
      send,
      h(
        "p",
        { class: "note" },
        "Folders arrive with their structure. Post-quantum encrypted · ",
        h("a", { attrs: { href: "/how" } }, "How it works"),
      ),
    ],
  });
  draw();
}

/** The files sent with one press (D54): the first of them to reach the server carries the bot check's
 * token, which works once. */
interface Delivery {
  id: string;
  /** True once a file of it has reached the server: the others need no check. */
  started: boolean;
  check?: string;
}

/** Gets the check's token for a delivery that needs one. */
async function checkHuman(delivery: Delivery, said: HTMLElement) {
  const check = await humanToken(() => {
    said.textContent = "Checking that you're a person…";
  });
  if (check !== undefined) delivery.check = check;
}

async function startSending(
  api: Api,
  request: OpenedRequest,
  items: Item[],
  delivery: Delivery,
  done = new Set<Picked>(),
): Promise<void> {
  const side = () => [pqMark(), requestBox(request)];
  try {
    await uploadAll({
      items,
      done,
      words: {
        doing: "Sending",
        did: "Sent",
        stop: "Stop sending",
        until: "it says Sent",
      },
      side: side(),
      send: (file, options) => {
        const { check } = delivery;
        delete delivery.check;
        return sendFile(api, request, file, {
          ...options,
          deliveryId: delivery.id,
          ...(!delivery.started && check !== undefined && { check }),
          onProgress: (progress) => {
            delivery.started = true;
            options.onProgress(progress);
          },
        });
      },
      finished: () => {
        sent(api, request, items);
      },
    });
  } catch (error) {
    const code = codeOf(error);
    const said = h(
      "p",
      { class: "sent-text" },
      `${code === "stopped" ? "" : problem(code) + " "}${String(done.size)} of ${plural(allFiles(items).length, "file")} were sent.`,
    );
    stoppedPage({
      title: code === "stopped" ? "Stopped." : "Sending stopped.",
      side: side(),
      said,
      again: "Encrypt and send the rest",
      goOn: () => {
        void (async () => {
          if (!delivery.started)
            try {
              await checkHuman(delivery, said);
            } catch (failure) {
              said.textContent = problem(codeOf(failure));
              return;
            }
          await startSending(api, request, items, delivery, done);
        })();
      },
      over: () => {
        void refreshed(api, request).then((fresh) => {
          choose(api, fresh);
        });
      },
    });
  }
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
      doneRows(items, "Sent"),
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
