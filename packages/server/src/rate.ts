// Per-visitor limits (DECISIONS D48; ARCHITECTURE.md, "Rate limits"), on top of each request's own
// limits and the service-wide safeguards:
//   - bursts: at most plan.rates[kind] calls a minute from one visitor, counted by Cloudflare's
//     rate-limiting binding on Workers (approximate, and per Cloudflare location) or in memory on Node;
//   - new requests a day from one visitor, at most plan.requestsPerVisitorPerDay, counted in the
//     database under an HMAC of the address keyed by a random salt made each day; the sweep deletes the
//     salt and the counts once the day is over.
// A visitor is the address the platform gives: CF-Connecting-IP on Workers, the connection's on Node;
// of an IPv6 address, its network (oneVisitor). Nothing here stores or logs an address.
import { random, toBase64url, utf8 } from "@almondtransfer-lite/crypto/bytes";
import type { Deps } from "./api.ts";
import type { Plan } from "./plan.ts";
import { utcDay } from "./safeguards.ts";
import { rows, sql } from "./sql.ts";

export type RateKind = keyof Plan["rates"];

/** The visitor of every call whose address the platform does not give: they share one count. */
export const UNKNOWN_VISITOR = "unknown";

/**
 * What the limits count an address as (D69). One IPv6 connection usually has a whole /64, more addresses
 * than could ever be counted one by one, so an IPv6 address counts as its /64. An IPv4 address
 * counts as itself, also when written as IPv6 (::ffff:192.0.2.1) or with a port, as some proxies do.
 */
export function oneVisitor(address: string): string {
  const withPort = /^\[(.*)\](?::\d+)?$|^(\d+(?:\.\d+){3}):\d+$/.exec(address);
  const bare = withPort?.[1] ?? withPort?.[2] ?? address;
  if (!bare.includes(":")) return bare;
  let host: string;
  try {
    // The URL parser writes every IPv6 address one way. It takes no zone (%eth0).
    host = new URL(`http://[${bare.replace(/%.*$/, "")}]/`).hostname;
  } catch {
    return bare;
  }
  const [front = "", back] = host.slice(1, -1).split("::");
  const list = (part: string | undefined) => (part ? part.split(":") : []);
  const groups =
    back === undefined
      ? list(front)
      : [
          ...list(front),
          ...Array<string>(8 - list(front).length - list(back).length).fill(
            "0",
          ),
          ...list(back),
        ];
  if (groups.slice(0, 6).join(":") === "0:0:0:0:0:ffff")
    return groups
      .slice(6)
      .flatMap((group) => {
        const value = parseInt(group, 16);
        return [value >> 8, value & 255];
      })
      .join(".");
  return `${groups.slice(0, 4).join(":")}::/64`;
}

export interface Limiter {
  /** Counts a call of this kind from the visitor; false if they are over the minute's limit. */
  allow(kind: RateKind, visitor: string): Promise<boolean>;
}

/** Fixed one-minute windows in this process's memory: for Node, and for tests. */
export function memoryLimiter(
  rates: Plan["rates"],
  now: () => number,
): Limiter {
  let window = -1;
  let counts = new Map<string, number>();
  return {
    allow(kind, visitor) {
      const current = Math.floor(now() / 60_000);
      if (current !== window) {
        window = current;
        counts = new Map();
      }
      const key = `${kind} ${visitor}`;
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return Promise.resolve(count <= rates[kind]);
    },
  };
}

/** What a visitor may make only so many of in a day, each counted in its own column. */
const COUNTS = {
  requests: `INSERT INTO visitors (day, key, requests) VALUES (?, ?, 1)
       ON CONFLICT (day, key) DO UPDATE SET requests = requests + 1
         WHERE requests < ?
       RETURNING requests`,
  shares: `INSERT INTO visitors (day, key, requests, shares) VALUES (?, ?, 0, 1)
       ON CONFLICT (day, key) DO UPDATE SET shares = shares + 1
         WHERE shares < ?
       RETURNING shares`,
  confirms: `INSERT INTO visitors (day, key, requests, confirms) VALUES (?, ?, 0, 1)
       ON CONFLICT (day, key) DO UPDATE SET confirms = confirms + 1
         WHERE confirms < ?
       RETURNING confirms`,
} as const;

/** The day, and the key a visitor or an address is counted under on it. */
async function keyToday(
  deps: Pick<Deps, "db" | "now">,
  who: string,
): Promise<{ day: string; key: string }> {
  const day = utcDay(deps.now());
  const [, found] = await deps.db.batch([
    sql(
      `INSERT INTO salts (day, salt) VALUES (?, ?) ON CONFLICT DO NOTHING`,
      day,
      random(32),
    ),
    sql(`SELECT salt FROM salts WHERE day = ?`, day),
  ]);
  const salt = found?.[0]?.["salt"];
  if (!(salt instanceof Uint8Array)) throw new Error("rate: no salt");
  // HMAC-SHA-256 (RFC 2104) under the day's random salt: the count can be found again from the same
  // address that day, and once the salt is deleted, not at all.
  const hmac = await crypto.subtle.importKey(
    "raw",
    new Uint8Array(salt),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const key = toBase64url(
    new Uint8Array(
      await crypto.subtle.sign("HMAC", hmac, new Uint8Array(utf8(who))),
    ),
  );
  return { day, key };
}

/** Counts a new request, share or first email from the visitor today; false once there have been `most`.
 * First emails are also counted by the mailbox they go to (D75, D79). */
export async function countToday(
  deps: Pick<Deps, "db" | "now">,
  who: string,
  what: keyof typeof COUNTS,
  most: number,
): Promise<boolean> {
  const { day, key } = await keyToday(deps, who);
  const [counted] = await rows(deps.db, sql(COUNTS[what], day, key, most));
  return counted !== undefined;
}

/** Takes one first email off a mailbox's count, once its owner has confirmed it: the limit is on those
 * that nobody answers. */
export async function forgetConfirm(
  deps: Pick<Deps, "db" | "now">,
  who: string,
): Promise<void> {
  const { day, key } = await keyToday(deps, who);
  await deps.db.batch([
    sql(
      `UPDATE visitors SET confirms = confirms - 1 WHERE day = ? AND key = ? AND confirms > 0`,
      day,
      key,
    ),
  ]);
}
