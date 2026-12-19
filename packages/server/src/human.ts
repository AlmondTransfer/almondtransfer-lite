// The bot check (DECISIONS D43, D54): Cloudflare Turnstile's siteverify says whether a token was solved
// in a browser on the instance's check page. Cloudflare counts each token's use: one use, for 300 seconds
// (developers.cloudflare.com/turnstile/get-started/server-side-validation). Only the secret and the token
// are sent: no address.

/** True when the token passed, false when it did not; throws HumanCheckUnavailable when nobody can say. */
export type HumanCheck = (token: string) => Promise<boolean>;

export const SITEVERIFY =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";
/** The longest token Turnstile makes. */
export const HUMAN_TOKEN_MAX = 2048;
const WAIT_MS = 10_000;

/** Siteverify could not be asked, or refused the instance's own secret: not the visitor's fault. */
export class HumanCheckUnavailable extends Error {
  constructor(why: string) {
    super(why);
    this.name = "HumanCheckUnavailable";
  }
}

// Codes about the call itself, not the token (the same page, "Error codes").
const OURS = new Set([
  "missing-input-secret",
  "invalid-input-secret",
  "bad-request",
  "internal-error",
]);

/**
 * Turnstile's check for this instance. `hostname` is the check page's, which a passing reply must name:
 * Cloudflare's test keys always name example.com.
 */
export function turnstile(
  secret: string,
  hostname: string,
  fetcher: typeof fetch = (input, init) => fetch(input, init),
): HumanCheck {
  if (secret === "" || hostname === "")
    throw new Error("turnstile: a secret and a hostname are needed");
  return async (token) => {
    if (token === "" || token.length > HUMAN_TOKEN_MAX) return false;
    let reply: unknown;
    try {
      const response = await fetcher(SITEVERIFY, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ secret, response: token }),
        signal: AbortSignal.timeout(WAIT_MS),
      });
      if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
      reply = await response.json();
    } catch (error) {
      throw new HumanCheckUnavailable(
        error instanceof Error ? error.message : "siteverify",
      );
    }
    if (typeof reply !== "object" || reply === null)
      throw new HumanCheckUnavailable("siteverify: not an object");
    const { success, hostname: solvedOn } = reply as Record<string, unknown>;
    const codes = (reply as Record<string, unknown>)["error-codes"];
    if (success === true) return solvedOn === hostname;
    const ours = Array.isArray(codes)
      ? codes.filter((code) => typeof code === "string" && OURS.has(code))
      : [];
    if (ours.length > 0) throw new HumanCheckUnavailable(ours.join(", "));
    return false;
  };
}

/**
 * The instance's check from its settings: none without either, Turnstile with both. With only one, every
 * call that needs the check is refused as unavailable, and nothing else stops.
 */
export function humanCheck(
  secret: string | undefined,
  hostname: string | undefined,
): HumanCheck | undefined {
  const given = [secret, hostname].filter(
    (value) => value !== undefined && value !== "",
  );
  if (given.length === 0) return undefined;
  if (
    secret === undefined ||
    secret === "" ||
    hostname === undefined ||
    hostname === ""
  )
    return () =>
      Promise.reject(
        new HumanCheckUnavailable(
          "set TURNSTILE_SECRET and TURNSTILE_HOSTNAME together",
        ),
      );
  return turnstile(secret, hostname);
}
