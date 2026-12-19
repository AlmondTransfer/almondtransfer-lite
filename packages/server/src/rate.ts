// Per-visitor limits (DECISIONS D48; ARCHITECTURE.md, "Rate limits"), on top of each request's own
// limits and the service-wide safeguards:
//   - bursts: at most plan.rates[kind] calls a minute from one visitor, counted by Cloudflare's
//     rate-limiting binding on Workers (approximate, and per Cloudflare location) or in memory on Node;
//   - new requests a day from one visitor, at most plan.requestsPerVisitorPerDay, counted in the
//     database under an HMAC of the address keyed by a random salt made each day; the sweep deletes the
//     salt and the counts once the day is over.
// A visitor is the address the platform gives: CF-Connecting-IP on Workers, the connection's on Node.
// Nothing here stores or logs an address.
import { random, toBase64url, utf8 } from "@almondtransfer-lite/crypto/bytes";
import type { Deps } from "./api.ts";
import type { Plan } from "./plan.ts";
import { utcDay } from "./safeguards.ts";
import { rows, sql } from "./sql.ts";

export type RateKind = keyof Plan["rates"];

/** The visitor of every call whose address the platform does not give: they share one count. */
export const UNKNOWN_VISITOR = "unknown";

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

/** Counts a new request from the visitor today; false once they have made as many as the plan allows. */
export async function countRequest(
  deps: Pick<Deps, "db" | "plan" | "now">,
  visitor: string,
): Promise<boolean> {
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
      await crypto.subtle.sign("HMAC", hmac, new Uint8Array(utf8(visitor))),
    ),
  );
  const [counted] = await rows(
    deps.db,
    sql(
      `INSERT INTO visitors (day, key, requests) VALUES (?, ?, 1)
       ON CONFLICT (day, key) DO UPDATE SET requests = requests + 1
         WHERE requests < ?
       RETURNING requests`,
      day,
      key,
      deps.plan.requestsPerVisitorPerDay,
    ),
  );
  return counted !== undefined;
}
