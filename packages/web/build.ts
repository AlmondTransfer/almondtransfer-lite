// Builds the app into a directory: the page, with its script and styles inside it, and the fonts and
// icon. The page's policy lets it reach only its own origin and the bucket (L5), and runs only the
// script and styles whose hashes it names (ARCHITECTURE.md, "The pages"; DECISIONS D49). With the bot
// check (D54), the page may also frame the check page's origin, and the check page is built into a
// directory of its own, never served from the app's origin.
//
//   BUCKET_ORIGIN=https://<bucket host> node build.ts
//
// BUCKET_ORIGIN defaults to S3_ENDPOINT's origin. Without either, the app cannot reach a bucket.
import { build } from "esbuild";
import { createHash } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Operator } from "./src/operator.ts";
import { securityUrl, sourceUrl } from "./src/product.ts";

const here = (path: string): string =>
  fileURLToPath(new URL(path, import.meta.url));

/** An http(s) origin such as https://example.com:8443, or an error. */
export function originOf(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new Error(`build: not http(s): ${value}`);
  return url.origin;
}

/** A CSP hash source for this text, as the browser hashes an inline element's contents. */
const hashOf = (text: string) =>
  `sha384-${createHash("sha384").update(text, "utf8").digest("base64")}`;

/** Text that the HTML parser would end, or change, inside a <script> or <style>: it would no longer be
 * the text that was hashed. */
const UNSAFE_INSIDE = /<\/script|<\/style|<!--|\r|\0/i;

/** The template with each placeholder given its value, where each must be exactly once. `elements`, the
 * script and style elements as written, must each be there once, so that the hashed text is all that is
 * inside each. */
function filled(
  file: string,
  template: string,
  elements: readonly string[],
  inside: readonly (readonly ["script" | "styles", string])[],
  values: readonly (readonly [string, string])[],
): string {
  for (const [what, text] of inside)
    if (UNSAFE_INSIDE.test(text))
      throw new Error(
        `build: the ${what} cannot go inside the page as they are`,
      );
  for (const element of elements)
    if (template.split(element).length !== 2)
      throw new Error(`build: ${file} should have ${element} once`);
  // One pass over the template, so nothing put in is read as a placeholder, and no "$" in the script
  // is read as a replacement pattern.
  const names = values.map(([name]) => name);
  const parts = template.split(new RegExp(`(${names.join("|")})`));
  for (const name of names)
    if (parts.filter((part) => part === name).length !== 1)
      throw new Error(`build: ${file} should have ${name} once`);
  const value = new Map(values);
  return parts.map((part) => value.get(part) ?? part).join("");
}

/** The page: the template with the bucket's origin and the check page's, and the script and styles
 * inside it, named by their hashes in its policy. Every placeholder must be there exactly once. */
export function pageFrom(
  template: string,
  bucketOrigin: string | undefined,
  script: string,
  style: string,
  checkOrigin?: string,
): string {
  return filled(
    "index.html",
    template,
    ["<style>APP_CSS</style>", '<script type="module">APP_JS</script>'],
    [
      ["script", script],
      ["styles", style],
    ],
    [
      [
        "BUCKET_ORIGIN",
        bucketOrigin === undefined ? "" : originOf(bucketOrigin),
      ],
      [
        "CHECK_ORIGIN",
        checkOrigin === undefined ? "'none'" : originOf(checkOrigin),
      ],
      ["APP_JS_HASH", hashOf(script)],
      ["APP_CSS_HASH", hashOf(style)],
      ["APP_CSS", style],
      ["APP_JS", script],
    ],
  );
}

/** Cloudflare's script for the check, loaded from where Cloudflare says, as it changes (D54). */
export const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";
const CHECK_STYLE = "html,body{margin:0;overflow:hidden}\n";
/** A Turnstile sitekey: Cloudflare's are letters, digits, "_" and "-". */
const SITE_KEY = /^[0-9A-Za-z_-]{1,100}$/;

/** The check page and its headers, for the app at `appOrigin`, which alone may frame it (D54). */
export function checkPageFrom(
  template: string,
  appOrigin: string,
  script: string,
): { page: string; headers: string } {
  const page = filled(
    "check.html",
    template,
    ["<style>CHECK_CSS</style>", "<script>CHECK_JS</script>"],
    [
      ["script", script],
      ["styles", CHECK_STYLE],
    ],
    [
      ["CHECK_CSS", CHECK_STYLE],
      ["CHECK_JS", script],
    ],
  );
  const policy = [
    "default-src 'none'",
    `script-src '${hashOf(script)}' ${TURNSTILE_ORIGIN}`,
    `style-src '${hashOf(CHECK_STYLE)}'`,
    `frame-src ${TURNSTILE_ORIGIN}`,
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${originOf(appOrigin)}`,
  ].join("; ");
  // Workers static assets' _headers format; the Node server reads the same file (node.ts).
  const headers = [
    "/*",
    `  Content-Security-Policy: ${policy}`,
    "  X-Content-Type-Options: nosniff",
    // Asked for again each time, and never changed on the way (no analytics script added).
    "  Cache-Control: no-cache, no-transform",
    "  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "  Strict-Transport-Security: max-age=31536000",
    "",
  ].join("\n");
  return { page, headers };
}

async function bundle(
  entry: string,
  format: "esm" | "iife",
  define: Record<string, string>,
): Promise<string> {
  const bundled = await build({
    entryPoints: [here(entry)],
    outfile: "out.js",
    write: false,
    bundle: true,
    format,
    platform: "browser",
    target: "es2023",
    minify: true,
    legalComments: "none",
    logLevel: "warning",
    define: Object.fromEntries(
      Object.entries(define).map(([name, value]) => [
        name,
        JSON.stringify(value),
      ]),
    ),
  });
  return new TextDecoder("utf-8", { fatal: true }).decode(
    bundled.outputFiles[0]?.contents,
  );
}

// Who runs the instance (D56): plain names, and email addresses.
const NAME = /^[\p{L}\p{N} .,'&()-]{1,100}$/u;
const EMAIL = /^[A-Za-z0-9._%+-]{1,64}@([A-Za-z0-9-]{1,63}\.)+[A-Za-z]{2,63}$/;

/** Who runs the instance, checked, from its settings: its terms and privacy notice name them. */
export function operatorFrom(value: unknown): Operator {
  const fields = ["name", "law", "privacy", "abuse"] as const;
  if (
    typeof value !== "object" ||
    value === null ||
    Object.keys(value).sort().join() !== [...fields].sort().join()
  )
    throw new Error(
      `build: operator needs ${fields.join(", ")} and nothing else`,
    );
  const given = value as Record<string, unknown>;
  const text = (field: string, form: RegExp) => {
    const v = given[field];
    if (typeof v !== "string" || !form.test(v) || v.trim() !== v)
      throw new Error(`build: operator ${field} is not allowed`);
    return v;
  };
  return {
    name: text("name", NAME),
    law: text("law", NAME),
    privacy: text("privacy", EMAIL),
    abuse: text("abuse", EMAIL),
  };
}

/** `checkOrigin`: where the check page is served, for an instance with the bot check. `operator`: who
 * runs it, for an instance with terms and a privacy notice. `postQuantumTls`: its pages, check page and
 * bucket all take post-quantum key exchange in TLS, so How it works may say so (D61). */
export async function buildApp(
  out: string,
  bucketOrigin: string | undefined,
  checkOrigin?: string,
  operator?: Operator,
  postQuantumTls = false,
): Promise<void> {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const script = await bundle("src/main.ts", "esm", {
    CHECK_ORIGIN: checkOrigin === undefined ? "" : originOf(checkOrigin),
    OPERATOR:
      operator === undefined ? "" : JSON.stringify(operatorFrom(operator)),
    POST_QUANTUM_TLS: postQuantumTls ? "1" : "",
  });
  const style = readFileSync(here("app.css"), "utf8");
  cpSync(here("fonts"), join(out, "fonts"), { recursive: true });
  cpSync(here("favicon.svg"), join(out, "favicon.svg"));
  // The pages' headers on Workers static assets; the Node server sets the same ones itself (node.ts).
  cpSync(here("_headers"), join(out, "_headers"));
  const page = pageFrom(
    readFileSync(here("index.html"), "utf8"),
    bucketOrigin,
    script,
    style,
    checkOrigin,
  );
  writeFileSync(join(out, "index.html"), page);
}

/** Days from the build to security.txt's Expires: RFC 9116 recommends less than a year, so an instance
 * left undeployed that long stops saying who looks after it. */
const SECURITY_TXT_DAYS = 364;

/** RFC 9116's security.txt for the instance at `appOrigin` (D65): a problem is reported privately through
 * the repository, as SECURITY.md says. */
export function securityTxtFor(appOrigin: string, now: Date): string {
  const origin = originOf(appOrigin);
  if (!origin.startsWith("https://"))
    throw new Error("build: security.txt is only for an https origin");
  const day = 24 * 60 * 60 * 1000;
  const expires = new Date(
    (Math.floor(now.getTime() / day) + SECURITY_TXT_DAYS) * day,
  );
  return [
    `Contact: ${sourceUrl}/security/advisories/new`,
    `Expires: ${expires.toISOString().slice(0, 19)}Z`,
    `Policy: ${securityUrl}`,
    "Preferred-Languages: en",
    `Canonical: ${origin}/.well-known/security.txt`,
    "",
  ].join("\n");
}

/** Puts security.txt in the built app, at /.well-known/security.txt. */
export function writeSecurityTxt(
  out: string,
  appOrigin: string,
  now = new Date(),
): void {
  mkdirSync(join(out, ".well-known"), { recursive: true });
  writeFileSync(
    join(out, ".well-known", "security.txt"),
    securityTxtFor(appOrigin, now),
  );
}

/** The check page, for the app at `appOrigin`, with the instance's Turnstile sitekey (D54). */
export async function buildCheck(
  out: string,
  appOrigin: string,
  siteKey: string,
): Promise<void> {
  if (!SITE_KEY.test(siteKey))
    throw new Error("build: not a Turnstile sitekey");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const script = await bundle("src/check.ts", "iife", {
    APP_ORIGIN: originOf(appOrigin),
    SITE_KEY: siteKey,
  });
  const { page, headers } = checkPageFrom(
    readFileSync(here("check.html"), "utf8"),
    appOrigin,
    script,
  );
  writeFileSync(join(out, "index.html"), page);
  writeFileSync(join(out, "_headers"), headers);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const bucket = process.env["BUCKET_ORIGIN"] ?? process.env["S3_ENDPOINT"];
  if (bucket === undefined)
    console.warn(
      "build: no BUCKET_ORIGIN or S3_ENDPOINT: the app will not reach a bucket",
    );
  // With the bot check (D54): CHECK_ORIGIN, the check page's origin; APP_ORIGIN, the app's, which alone
  // may frame it; TURNSTILE_SITE_KEY, the instance's sitekey.
  const check = process.env["CHECK_ORIGIN"];
  await buildApp(here("dist"), bucket, check);
  if (check !== undefined) {
    const app = process.env["APP_ORIGIN"];
    const key = process.env["TURNSTILE_SITE_KEY"];
    if (app === undefined || key === undefined)
      throw new Error(
        "build: CHECK_ORIGIN needs APP_ORIGIN and TURNSTILE_SITE_KEY",
      );
    await buildCheck(here("dist-check"), app, key);
  }
}
