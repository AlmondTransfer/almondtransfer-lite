// What this browser remembers. The inbox's secret is kept so that the inbox opens here without its link
// (PRODUCT.md); with a password, only the browser that asked also keeps the root made with it, so it alone
// opens without the password (FORMAT.md section 1a). Like any page data it is readable by scripts on this
// origin, which is why the app loads none but its own (L5). A sender's request link is kept for the tab only, so a reload still works.
import { fromBase64url, toBase64url } from "@almondtransfer-lite/crypto";

export interface SavedInbox {
  id: string;
  secret: string;
  /** The inbox has a password. */
  password?: boolean;
  /** With a password, the root of its keys: kept by the browser that asked only. */
  root?: string;
  name: string;
  createdAt: number;
  /** When the link stops taking files; files are kept as long again after they arrive. */
  expiresAt: number;
  keepFor: number;
  maxFiles: number;
  maxBytes: number;
}

const INBOXES = "inboxes";

function read(): SavedInbox[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(INBOXES) ?? "[]");
    return Array.isArray(value) ? (value as SavedInbox[]) : [];
  } catch {
    return [];
  }
}

function write(inboxes: SavedInbox[]): void {
  try {
    localStorage.setItem(INBOXES, JSON.stringify(inboxes));
  } catch {
    // Storage may be off or full (private windows): the inbox link still works.
  }
}

/** Inboxes not yet past their last possible file, newest first. */
export function savedInboxes(now = Date.now()): SavedInbox[] {
  const all = read();
  const live = all.filter((inbox) => inbox.expiresAt + inbox.keepFor > now);
  if (live.length !== all.length) write(live);
  return live.sort((a, b) => b.createdAt - a.createdAt);
}

export const savedInbox = (id: string) =>
  read().find((inbox) => inbox.id === id);

export function saveInbox(inbox: SavedInbox): void {
  write([inbox, ...read().filter((other) => other.id !== inbox.id)]);
}

export function forgetInbox(id: string): void {
  write(read().filter((inbox) => inbox.id !== id));
}

export const secretOf = (inbox: SavedInbox) => fromBase64url(inbox.secret, 32);
/** The root of the inbox's keys, if this browser has it without asking for the password. */
export const savedRoot = (inbox: SavedInbox): Uint8Array | undefined =>
  inbox.root !== undefined
    ? fromBase64url(inbox.root, 32)
    : inbox.password
      ? undefined
      : secretOf(inbox);
export const encodeSecret = (secret: Uint8Array) => toBase64url(secret);

const linkKey = (id: string) => `link:${id}`;

export function rememberLinkKey(id: string, key: string): void {
  try {
    sessionStorage.setItem(linkKey(id), key);
  } catch {
    // Without storage, a reload needs the link again.
  }
}

export function rememberedLinkKey(id: string): string | undefined {
  try {
    return sessionStorage.getItem(linkKey(id)) ?? undefined;
  } catch {
    return undefined;
  }
}
