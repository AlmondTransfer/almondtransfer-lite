// The bot check (DECISIONS D43, D54). Cloudflare Turnstile runs on a page of its own, at another origin,
// in a sandboxed frame: its script never runs on this origin, which keeps the inbox keys (L5). The frame
// starts at the first click or key press on a page that needs it, so Cloudflare sees only people who use
// that page. It stays out of sight unless Cloudflare wants a click. Its tokens are read only from that
// frame, at that origin.
import { ClientError } from "@almondtransfer-lite/client";
import { h } from "./dom.ts";

/** Set by the build: the check page's origin, or "" for an instance without the check. */
declare const CHECK_ORIGIN: string;
const ORIGIN = typeof CHECK_ORIGIN === "string" ? CHECK_ORIGIN : "";
/** True on an instance with the check, so the pages can say what it is. */
export const humanCheckOn = ORIGIN !== "";
/** Turnstile's longest token. */
const TOKEN_MAX = 2048;
/** How long the check page has to load before it is taken as failed. */
const LOAD_MS = 20_000;

let frame: HTMLIFrameElement | undefined;
let box: HTMLElement | undefined;
let loaded = false;
let token: string | undefined;
let failed = false;
let waiter: { resolve: () => void; reject: (error: Error) => void } | undefined;

function wake(error?: Error): void {
  const waiting = waiter;
  waiter = undefined;
  if (error) waiting?.reject(error);
  else waiting?.resolve();
}

function fail(): void {
  failed = true;
  wake(new ClientError("human-check-failed"));
}

function show(shown: boolean): void {
  box?.classList.toggle("is-shown", shown);
  box?.setAttribute("aria-hidden", String(!shown));
}

function start(): void {
  if (ORIGIN === "" || frame) return;
  frame = h("iframe", {
    attrs: {
      src: `${ORIGIN}/`,
      title: "Check that you're a person",
      // Its own origin, scripts, and Cloudflare's privacy and help links in new tabs; no forms, no
      // downloads, and no way to change this page's address.
      sandbox:
        "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox",
      referrerpolicy: "no-referrer",
    },
  });
  box = h(
    "div",
    { class: "human", attrs: { "aria-hidden": "true" } },
    h("p", {}, "One quick check that you're a person."),
    frame,
  );
  document.body.append(box);
  setTimeout(() => {
    if (!loaded) fail();
  }, LOAD_MS);
}

addEventListener("message", (event) => {
  if (!frame || event.origin !== ORIGIN || event.source !== frame.contentWindow)
    return;
  const data: unknown = event.data;
  if (typeof data !== "object" || data === null || !("kind" in data)) return;
  switch (data.kind) {
    case "ready":
      loaded = true;
      break;
    case "token":
      if (
        "token" in data &&
        typeof data.token === "string" &&
        data.token !== "" &&
        data.token.length <= TOKEN_MAX
      ) {
        token = data.token;
        failed = false;
        show(false);
        wake();
      }
      break;
    case "expired":
      token = undefined;
      break;
    case "show":
      show(true);
      break;
    case "hide":
      show(false);
      break;
    case "error":
      token = undefined;
      fail();
      break;
  }
});

/** Starts the check at the first click or key press, on a page that will need a token. */
export function armHumanCheck(): void {
  if (ORIGIN === "") return;
  for (const type of ["pointerdown", "keydown"])
    addEventListener(type, start, { once: true, capture: true });
}

/**
 * A token for one call to the API, or undefined on an instance without the check. If none is ready yet,
 * `waiting` is called and this waits for one; it fails with "human-check-failed". The check then makes
 * the next token.
 */
export async function humanToken(
  waiting?: () => void,
): Promise<string | undefined> {
  if (ORIGIN === "") return undefined;
  start();
  if (token === undefined) {
    if (failed && loaded) {
      failed = false;
      frame?.contentWindow?.postMessage("reset", ORIGIN);
    } else if (failed) throw new ClientError("human-check-failed");
    waiting?.();
    await new Promise<void>((resolve, reject) => {
      waiter = { resolve, reject };
    });
  }
  const taken = token;
  token = undefined;
  if (taken === undefined) throw new ClientError("human-check-failed");
  frame?.contentWindow?.postMessage("reset", ORIGIN);
  return taken;
}
