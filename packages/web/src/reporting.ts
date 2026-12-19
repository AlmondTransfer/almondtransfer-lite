// Reading the link someone reports (D41). An inbox link is refused here, in the browser: it opens the
// files, and must never be sent anywhere. A request link's key stays in the browser too: it is used
// only to read the request's name and message.
import { fromBase64url } from "@almondtransfer-lite/crypto";

export type ReportedLink =
  { id: string; key: Uint8Array | undefined } | { error: string };

export function readReportedLink(text: string, origin: string): ReportedLink {
  const trimmed = text.trim();
  if (trimmed === "") return { error: "Paste the link you were sent." };
  let url: URL;
  try {
    url = new URL(
      /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`,
    );
  } catch {
    return { error: `That isn't a link. It starts with ${origin}/r/` };
  }
  if (url.origin !== origin)
    return {
      error: `That link isn't from this site. Ours start with ${origin}/r/`,
    };
  if (/^\/o\/[A-Za-z0-9_-]{22}$/.test(url.pathname))
    return {
      error:
        "That is an inbox link: it opens someone's files, so it isn't sent. Report the link used to send files, with /r/ in it.",
    };
  const id = /^\/r\/([A-Za-z0-9_-]{22})$/.exec(url.pathname)?.[1];
  if (!id)
    return { error: `That isn't a request link. It starts with ${origin}/r/` };
  try {
    return {
      id,
      key: url.hash === "" ? undefined : fromBase64url(url.hash.slice(1), 32),
    };
  } catch {
    return { id, key: undefined };
  }
}

/** `text` cut to at most `max` bytes of UTF-8, between characters. */
export function fit(text: string, max: number): string {
  let used = 0;
  let kept = "";
  for (const char of text) {
    const point = char.codePointAt(0) ?? 0;
    const bytes =
      point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
    if (used + bytes > max) break;
    used += bytes;
    kept += char;
  }
  return kept;
}
