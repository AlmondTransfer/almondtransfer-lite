// What this browser remembers. An inbox's secret is kept so that the inbox opens here without its link
// (PRODUCT.md); with a password, only the browser that asked also keeps the root made with it, so it alone
// opens without the password (FORMAT.md section 1a). A share is kept the same way, with the token that
// deletes it, which no link holds (section 1b). Like any page data it is readable by scripts on this
// origin, which is why the app loads none but its own (L5). A link someone opens, to send files or to
// download them, is kept for the tab only, so a reload still works.
import { fromBase64url, toBase64url } from "@almondtransfer-lite/crypto";

interface Saved {
  id: string;
  secret: string;
  /** It has a password. */
  password?: boolean;
  /** With a password, the root of its keys: kept by the browser that made it only. */
  root?: string;
  name: string;
  createdAt: number;
  /** An inbox: when its link stops taking files. A share: when its link and files end. */
  expiresAt: number;
}

export interface SavedInbox extends Saved {
  /** Files are kept this long after they arrive. */
  keepFor: number;
  maxFiles: number;
  maxBytes: number;
}

export interface SavedShare extends Saved {
  manageToken: string;
}

/** One list in this browser's storage; what is past its end is dropped when the list is read. */
function kept<T extends Saved>(key: string, endOf: (item: T) => number) {
  const read = (): T[] => {
    try {
      const value: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
      return Array.isArray(value) ? (value as T[]) : [];
    } catch {
      return [];
    }
  };
  const write = (items: T[]): boolean => {
    try {
      localStorage.setItem(key, JSON.stringify(items));
      return true;
    } catch {
      return false; // Storage may be off or full (private windows): the link still works.
    }
  };
  return {
    /** Those that have not ended, newest first. */
    live(now = Date.now()): T[] {
      const all = read();
      const live = all.filter((item) => endOf(item) > now);
      if (live.length !== all.length) write(live);
      return live.sort((a, b) => b.createdAt - a.createdAt);
    },
    find: (id: string) => read().find((item) => item.id === id),
    /** False if the browser would not keep it. */
    save: (item: T) =>
      write([item, ...read().filter((other) => other.id !== item.id)]),
    forget: (id: string) => {
      write(read().filter((item) => item.id !== id));
    },
  };
}

export const inboxes = kept<SavedInbox>(
  "inboxes",
  (inbox) => inbox.expiresAt + inbox.keepFor,
);
export const shares = kept<SavedShare>("shares", (share) => share.expiresAt);

export const secretOf = (saved: Saved) => fromBase64url(saved.secret, 32);
/** The root of the keys, if this browser has it without asking for the password. */
export const savedRoot = (saved: Saved): Uint8Array | undefined =>
  saved.root !== undefined
    ? fromBase64url(saved.root, 32)
    : saved.password
      ? undefined
      : secretOf(saved);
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
