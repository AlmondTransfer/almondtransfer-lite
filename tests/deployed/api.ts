// The instance's API called from Node, as a client that skips the pages would. The service token's
// headers go to the instance's origin only (D55). Unless told not to, a call refused for too many tries
// waits a minute and is sent once more, so a test that is not about the rates does not depend on what
// ran before it from this machine.
import { setTimeout as sleep } from "node:timers/promises";
import type { Api } from "../../packages/client/src/index.ts";
import { access, origin } from "./page.ts";

const WINDOW = 61_000;

async function send(
  input: RequestInfo | URL,
  init: RequestInit = {},
  wait = true,
): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const headers = new Headers(init.headers);
  if (url.origin === origin)
    for (const [name, value] of Object.entries(access))
      headers.set(name, value);
  const response = await fetch(input, { ...init, headers });
  if (!wait || url.origin !== origin || response.status !== 429)
    return response;
  await sleep(WINDOW);
  return fetch(input, { ...init, headers });
}

/** For the client package's functions. */
export const api: Api = {
  base: origin,
  fetch: (input, init) => send(input, init),
};

export interface Reply {
  status: number;
  body: Record<string, unknown>;
}

/** One API call: `body` is sent as JSON, or as it is if it is text. */
export async function call(
  method: "GET" | "POST",
  path: string,
  body?: unknown,
  { wait = true } = {},
): Promise<Reply> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { "content-type": "application/json" };
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  const response = await send(origin + path, init, wait);
  const text = await response.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { text: text.slice(0, 200) };
  }
  return {
    status: response.status,
    body:
      typeof parsed === "object" && parsed !== null
        ? (parsed as Record<string, unknown>)
        : {},
  };
}
