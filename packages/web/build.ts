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
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Operator } from "./src/operator.ts";
import { productName, securityUrl, sourceUrl } from "./src/product.ts";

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

/** The page: the template with the bucket's origin and the check page's, the script and styles inside
 * it, named by their hashes in its policy, and the generic head (GENERIC_HEAD). Every placeholder must be
 * there exactly once. */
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
      ["PAGE_HEAD", GENERIC_HEAD],
    ],
  );
}

/** What search results and link previews say of a page that is not one of SITE_PAGES: a link's page
 * among them, which never shows a request's name (D59). */
export const GENERIC_DESCRIPTION =
  "Share files, or ask anyone for theirs, with one link. Files are encrypted on the device before they leave it: we can't open them. Free, no account.";

/** The pages anyone may land on: each is drawn into its own file at deploy (prerender.ts), with what
 * search results say of it, and listed in the sitemap (D67). */
export const SITE_PAGES: readonly {
  path: string;
  file: string;
  description: string;
  /** Only on an instance that names who runs it (D56). */
  operator?: true;
}[] = [
  {
    path: "/",
    file: "index.html",
    description:
      "Share files with one link, or ask anyone for theirs. Encrypted end to end and post-quantum before they leave the device. Free, open source, no account.",
  },
  {
    path: "/ask",
    file: "ask.html",
    description:
      "Ask anyone for files with one link. Files are encrypted on their device, end to end and post-quantum. Only you can open them. Free, open source, no account.",
  },
  {
    path: "/how",
    file: "how.html",
    description:
      "How it works: files are encrypted in the browser with ML-KEM-768 and X25519 together, what our server can see, and what it can't protect against.",
  },
  {
    path: "/faq",
    file: "faq.html",
    description:
      "Answers on sharing and asking for files, post-quantum encryption, who can open files, passwords, limits, cost, open source and hosting it yourself.",
  },
  {
    path: "/terms",
    file: "terms.html",
    description: "The terms for using Almond Transfer Lite.",
    operator: true,
  },
  {
    path: "/privacy",
    file: "privacy.html",
    description:
      "The privacy notice for Almond Transfer Lite: what is kept, what we can't see, and for how long.",
    operator: true,
  },
];

/** The pages of SITE_PAGES that an instance has. */
export const sitePages = (withOperator: boolean) =>
  SITE_PAGES.filter((page) => withOperator || page.operator === undefined);

/** Text for an HTML attribute or element. */
const escaped = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

export interface PageHead {
  title: string;
  description: string;
  /** The instance's origin, for the link preview's image (an absolute address). */
  origin?: string;
  /** With the origin, the page's address to cite (canonical). */
  path?: string;
  /** What the page is, for search engines (schema.org): data the page never runs. */
  data?: object;
}

/** The page's title, description and link preview (Open Graph), and with an origin, its image and
 * address. */
export function headFor(head: PageHead): string {
  const lines = [
    `<title>${escaped(head.title)}</title>`,
    `<meta name="description" content="${escaped(head.description)}" />`,
    `<meta property="og:title" content="${escaped(head.title)}" />`,
    `<meta property="og:description" content="${escaped(head.description)}" />`,
    '<meta property="og:type" content="website" />',
    `<meta property="og:site_name" content="${escaped(productName)}" />`,
  ];
  if (head.origin !== undefined) {
    const origin = originOf(head.origin);
    lines.push(
      `<meta property="og:image" content="${origin}/og-image.png" />`,
      '<meta property="og:image:width" content="1200" />',
      '<meta property="og:image:height" content="630" />',
      `<meta property="og:image:alt" content="${escaped(PREVIEW_ALT)}" />`,
      '<meta name="twitter:card" content="summary_large_image" />',
    );
    if (head.path !== undefined) {
      const address = escaped(new URL(head.path, origin).href);
      lines.push(
        `<link rel="canonical" href="${address}" />`,
        `<meta property="og:url" content="${address}" />`,
      );
    }
  }
  if (head.data !== undefined)
    lines.push(
      `<script type="application/ld+json">${JSON.stringify(head.data).replaceAll("<", "\\u003c")}</script>`,
    );
  return lines.join("\n    ");
}

/** What the link preview's image shows (scripts/images.ts), for those who cannot see it. */
const PREVIEW_ALT =
  "Almond Transfer Lite. Post-quantum, end-to-end encryption. Share and receive files privately. Free, open source, no account.";

/** The head of every page as built, before an instance's own (prerender.ts, writeSiteFiles). */
export const GENERIC_HEAD = headFor({
  title: productName,
  description: GENERIC_DESCRIPTION,
});
/** What follows the head in index.html. An instance's head starts as the generic one does, so the
 * generic one is found with what follows it, and a page is given its own head once only. */
const AFTER_HEAD = '\n    <meta name="theme-color"';

/** `page`, built with the generic head, with `head` in its place. */
export const withHead = (page: string, head: string): string =>
  replacedOnce(
    page,
    GENERIC_HEAD + AFTER_HEAD,
    head + AFTER_HEAD,
    "the generic head",
  );

/** What the first page is, for search engines (schema.org), in the words the product may use
 * (PRODUCT.md, "What it may say"). */
export function appData(appOrigin: string): object {
  return {
    "@context": "https://schema.org",
    "@type": "WebApplication",
    name: productName,
    url: `${originOf(appOrigin)}/`,
    description: SITE_PAGES[0]?.description,
    applicationCategory: "SecurityApplication",
    operatingSystem: "Any, in a web browser",
    browserRequirements: "Requires JavaScript",
    isAccessibleForFree: true,
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
    license: "https://www.gnu.org/licenses/agpl-3.0.html",
    sameAs: [sourceUrl],
    // The same @id as in almondtransfer.com's own data, so search engines see one organization.
    creator: {
      "@type": "Organization",
      "@id": "https://almondtransfer.com/#organization",
      name: "Almond Transfer",
      url: "https://almondtransfer.com",
    },
    featureList: [
      "Share files with one link",
      "Ask anyone for files, sent to a private inbox",
      "End-to-end encryption",
      "Post-quantum: ML-KEM-768 with X25519 (hybrid)",
      "No account",
      "Files delete themselves after the time chosen",
      "Free and open source",
    ],
  };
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
  emails = false,
): Promise<void> {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const script = await bundle("src/main.ts", "esm", {
    CHECK_ORIGIN: checkOrigin === undefined ? "" : originOf(checkOrigin),
    OPERATOR:
      operator === undefined ? "" : JSON.stringify(operatorFrom(operator)),
    POST_QUANTUM_TLS: postQuantumTls ? "1" : "",
    EMAILS: emails ? "1" : "",
  });
  const style = readFileSync(here("app.css"), "utf8");
  cpSync(here("fonts"), join(out, "fonts"), { recursive: true });
  cpSync(here("favicon.svg"), join(out, "favicon.svg"));
  // The icons and the link preview's image (scripts/images.ts), and the manifest, at the site's root.
  for (const file of readdirSync(here("images")))
    cpSync(join(here("images"), file), join(out, file));
  cpSync(here("site.webmanifest"), join(out, "site.webmanifest"));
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
  // The page for every address that is not drawn into a file of its own at deploy (prerender.ts): a
  // link's page, Report abuse, and all of them in a build that is not prerendered.
  writeFileSync(join(out, "app.html"), page);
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

/** robots.txt: every page may be read, by search engines and AI tools alike (D67). A link's page is
 * still never listed: its own header says so (X-Robots-Tag, D59), which a crawler must be let in to read. */
export function robotsTxtFor(appOrigin: string): string {
  return [
    "User-agent: *",
    "Content-Signal: search=yes, ai-input=yes, ai-train=yes",
    "Allow: /",
    "",
    `Sitemap: ${originOf(appOrigin)}/sitemap.xml`,
    "",
  ].join("\n");
}

/** The sitemap: the instance's pages (SITE_PAGES), as of `now`. */
export function sitemapFor(
  appOrigin: string,
  withOperator: boolean,
  now: Date,
): string {
  const origin = originOf(appOrigin);
  const day = now.toISOString().slice(0, 10);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...sitePages(withOperator).map(
      (page) =>
        `  <url><loc>${escaped(new URL(page.path, origin).href)}</loc><lastmod>${day}</lastmod></url>`,
    ),
    "</urlset>",
    "",
  ].join("\n");
}

/** llms.txt (llmstxt.org): what the service is, in a few lines an AI tool can read, with the pages and
 * the documents that say more. Only what the product may say (PRODUCT.md). */
export function llmsTxtFor(appOrigin: string, withOperator: boolean): string {
  const origin = originOf(appOrigin);
  const doc = (name: string) => `${sourceUrl}/blob/main/docs/${name}`;
  return [
    `# ${productName}`,
    "",
    "> A free, open-source web app for sharing files and asking for them. Share: you choose files and get one link that opens them. Ask: anyone with your link can send files to your private inbox, and only you can open them. Files are encrypted end to end and post-quantum, on the device they leave. No account. Files delete themselves after the time you choose.",
    "",
    "The encryption is hybrid, ML-KEM-768 with X25519, in the age file format, and runs in the browser. The server stores only encrypted files and never has a key that opens them. It does see file sizes, counts, timing and IP addresses. Made by Almond Transfer (https://almondtransfer.com). Licence: AGPL-3.0.",
    "",
    "## Pages",
    "",
    `- [Share files](${origin}/): choose files and get one link that opens them`,
    `- [Ask for files](${origin}/ask): make a link to send, and a private link to your inbox`,
    `- [How it works](${origin}/how): the encryption, what the server can see, and what it can't protect against`,
    `- [Frequently asked questions](${origin}/faq): passwords, how long files are kept, limits, cost, hosting it yourself`,
    "",
    "## Code and design",
    "",
    `- [Source code](${sourceUrl}): AGPL-3.0, TypeScript`,
    `- [Cryptography](${doc("CRYPTO.md")}): the choices, and the tests against published vectors`,
    `- [File format](${doc("FORMAT.md")}): keys, links and files`,
    `- [Threat model](${doc("THREAT-MODEL.md")}): what it protects, and what it does not`,
    `- [Host it yourself](${doc("SELF-HOSTING.md")}): one Docker container`,
    ...(withOperator
      ? [
          "",
          "## Optional",
          "",
          `- [Terms](${origin}/terms)`,
          `- [Privacy notice](${origin}/privacy)`,
        ]
      : []),
    "",
  ].join("\n");
}

/** `text` with `part` replaced by `by`, where `part` must be there exactly once. */
export function replacedOnce(
  text: string,
  part: string,
  by: string,
  what: string,
): string {
  const pieces = text.split(part);
  if (pieces.length !== 2)
    throw new Error(`build: ${what} is not in the page exactly once`);
  return pieces.join(by);
}

/** The instance's own files, from its address (D65, D67): robots.txt, the sitemap, llms.txt, and with
 * an operator security.txt; and app.html, the page of every link, given the link preview's image. Run
 * after prerender.ts, which starts from app.html as built. */
export function writeSiteFiles(
  out: string,
  appOrigin: string,
  operator: Operator | undefined,
  now = new Date(),
): void {
  const withOperator = operator !== undefined;
  writeFileSync(join(out, "robots.txt"), robotsTxtFor(appOrigin));
  writeFileSync(
    join(out, "sitemap.xml"),
    sitemapFor(appOrigin, withOperator, now),
  );
  writeFileSync(join(out, "llms.txt"), llmsTxtFor(appOrigin, withOperator));
  if (withOperator) writeSecurityTxt(out, appOrigin, now);
  const app = join(out, "app.html");
  writeFileSync(
    app,
    withHead(
      readFileSync(app, "utf8"),
      headFor({
        title: productName,
        description: GENERIC_DESCRIPTION,
        origin: appOrigin,
      }),
    ),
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
