// Reading the link someone reports (D41). An inbox link is refused here, in the browser: it opens the
// files, and must never be sent anywhere. The key in a request link or a share link stays in the browser
// too: it is used only to read the name and message.
import { readPrivateFragment } from "@almondtransfer-lite/client";
import { fromBase64url, requesterKeys } from "@almondtransfer-lite/crypto";

export type ReportedLink =
  { id: string; key: Uint8Array | undefined } | { error: string };

export function readReportedLink(text: string, origin: string): ReportedLink {
  const starts = `Ours start with ${origin}/s/ or ${origin}/r/`;
  const trimmed = text.trim();
  if (trimmed === "") return { error: "Paste the link you were sent." };
  let url: URL;
  try {
    url = new URL(
      /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`,
    );
  } catch {
    return { error: `That isn't a link. ${starts}` };
  }
  if (url.origin !== origin)
    return {
      error: `That link isn't from this site. ${starts}`,
    };
  if (/^\/o\/[A-Za-z0-9_-]{22}$/.test(url.pathname))
    return {
      error:
        "That is an inbox link: it opens someone's files, so it isn't sent. Report the link you were given, with /r/ or /s/ in it.",
    };
  const [, kind, id] =
    /^\/([rs])\/([A-Za-z0-9_-]{22})$/.exec(url.pathname) ?? [];
  if (!id)
    return { error: `That isn't a link to files or a request. ${starts}` };
  try {
    const fragment = url.hash.slice(1);
    return {
      id,
      key: kind === "r" ? fromBase64url(fragment, 32) : keyOfShare(fragment),
    };
  } catch {
    return { id, key: undefined };
  }
}

/** The key that reads a share's name and message. None with a password: it is not asked for here. */
function keyOfShare(fragment: string): Uint8Array | undefined {
  const { secret, password } = readPrivateFragment(fragment);
  try {
    if (password) return undefined;
    const { linkKey, ownerToken } = requesterKeys(secret);
    ownerToken.fill(0);
    return linkKey;
  } finally {
    secret.fill(0);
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
