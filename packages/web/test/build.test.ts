// The page builder (build.ts; DECISIONS D49): the script and styles go inside the page exactly as
// hashed, and the page's policy names those hashes and nothing else for scripts and styles.
//
// Seen failing on 2026-12-18:
// - "exactly": with the placeholders replaced one by one with String.replace ("$&" was read as a
//   pattern, and a placeholder's name inside the script was replaced).
// - "would end or change": with nothing refused.
// - "as written": with the elements not checked as written.
// - "frame only": with the app's frame-src left as 'self'; with the check page's frame-ancestors '*';
//   with 'unsafe-inline' added to its script-src; and with any sitekey accepted.
// - "who runs it": with a field more accepted; with any text accepted as an address; and with "<" and a
//   line break accepted in a name.
// Seen failing on 2026-12-19:
// - "security.txt": with an http origin accepted; and with Expires a year after the day, not a day less.
// - "the head": with the title not escaped; and with "<" left as it is in the structured data.
// - "the instance's files": with the sitemap listing the terms without an operator; and with
//   writeSiteFiles writing app.html's head whether or not the generic one was there.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  TURNSTILE_ORIGIN,
  buildCheck,
  checkPageFrom,
  operatorFrom,
  pageFrom,
  GENERIC_HEAD,
  SITE_PAGES,
  headFor,
  llmsTxtFor,
  robotsTxtFor,
  securityTxtFor,
  sitemapFor,
  writeSecurityTxt,
  writeSiteFiles,
} from "../build.ts";

const template = readFileSync(
  new URL("../index.html", import.meta.url),
  "utf8",
);
const hash = (text: string) =>
  `'sha384-${createHash("sha384").update(text, "utf8").digest("base64")}'`;
const policy = (page: string) =>
  /http-equiv="Content-Security-Policy"\s+content="([^"]*)"/.exec(page)?.[1] ??
  "";

test("the page holds its script and styles exactly, and its policy allows only their hashes", () => {
  // "$&" and "$1" would be read as replacement patterns by String.replace; a placeholder's name inside
  // the script must not be replaced.
  const script = 'document.title = "$& $1 APP_CSS BUCKET_ORIGIN é";\n';
  const style = "body { color: #123; }\n";
  const page = pageFrom(
    template,
    "https://bucket.example:8443/x",
    script,
    style,
  );
  assert.ok(page.includes(`<script type="module">${script}</script>`));
  assert.ok(page.includes(`<style>${style}</style>`));
  const csp = policy(page);
  assert.match(csp, /^default-src 'none'; /);
  const directive = (name: string) =>
    csp.split("; ").find((part) => part.startsWith(`${name} `));
  assert.equal(directive("script-src"), `script-src ${hash(script)}`);
  assert.equal(directive("style-src"), `style-src ${hash(style)}`);
  assert.equal(
    directive("connect-src"),
    "connect-src 'self' https://bucket.example:8443",
  );
  assert.equal(page.split("<script").length, 2, "one script");
  assert.doesNotMatch(page, /<link[^>]*stylesheet|\ssrc=|integrity=/);
});

test("text the HTML parser would end or change inside the page is refused", () => {
  const fine = pageFrom(template, undefined, "let a = 1;\n", "a{}\n");
  assert.ok(fine.includes("let a = 1;"), "positive control");
  for (const script of [
    'x = "</script>";',
    'x = "</SCRIPT ";',
    "x = '<!--';",
    "a;\r\nb;",
    "a\0",
  ])
    assert.throws(
      () => pageFrom(template, undefined, script, "a{}"),
      /the script cannot go inside/,
      JSON.stringify(script),
    );
  for (const style of ["a{content:'</style>'}", "a{}\r\n"])
    assert.throws(
      () => pageFrom(template, undefined, "a;", style),
      /the styles cannot go inside/,
      JSON.stringify(style),
    );
});

test("a template without each place exactly once, as written, is refused", () => {
  const broken = [
    template.replace("<style>APP_CSS</style>", "<style>\n  APP_CSS\n</style>"),
    template.replace(
      '<script type="module">APP_JS</script>',
      '<script type="module">APP_JS;</script>',
    ),
    template.replace("'APP_JS_HASH'", "'self'"),
    template.replace("BUCKET_ORIGIN", "BUCKET_ORIGIN BUCKET_ORIGIN"),
    template + '<script type="module">APP_JS</script>',
  ];
  for (const changed of broken) {
    assert.notEqual(changed, template, "the change applied");
    assert.throws(
      () => pageFrom(changed, undefined, "a;", "a{}"),
      /^Error: build: index.html should have/,
    );
  }
});

const checkTemplate = readFileSync(
  new URL("../check.html", import.meta.url),
  "utf8",
);
const directives = (csp: string) =>
  new Map(
    csp.split("; ").map((part) => {
      const [name = "", ...sources] = part.split(" ");
      return [name, sources.join(" ")];
    }),
  );

test("the app's page may frame only the check page's origin, and nothing without the check", () => {
  const withCheck = directives(
    policy(
      pageFrom(template, undefined, "a;", "a{}", "https://check.example/x?y"),
    ),
  );
  assert.equal(withCheck.get("frame-src"), "https://check.example");
  assert.equal(withCheck.get("default-src"), "'none'");
  const without = directives(
    policy(pageFrom(template, undefined, "a;", "a{}")),
  );
  assert.equal(without.get("frame-src"), "'none'");
});

test("the check page runs only its own script and Cloudflare's, and may be framed only by the app", () => {
  const script = 'var a = "$& CHECK_CSS";\n';
  const { page, headers } = checkPageFrom(
    checkTemplate,
    "https://app.example/",
    script,
  );
  assert.ok(page.includes(`<script>${script}</script>`));
  assert.ok(page.includes(`src="${TURNSTILE_ORIGIN}/turnstile/v0/api.js`));
  const lines = headers.split("\n");
  assert.equal(lines[0], "/*");
  const csp = lines
    .find((line) => line.startsWith("  Content-Security-Policy: "))
    ?.replace("  Content-Security-Policy: ", "");
  assert.ok(csp, "the policy is a header");
  const policyOf = directives(csp);
  assert.equal(policyOf.get("default-src"), "'none'");
  assert.equal(
    policyOf.get("script-src"),
    `${hash(script)} ${TURNSTILE_ORIGIN}`,
  );
  assert.equal(policyOf.get("frame-src"), TURNSTILE_ORIGIN);
  assert.equal(policyOf.get("frame-ancestors"), "https://app.example");
  assert.equal(policyOf.get("base-uri"), "'none'");
  assert.equal(policyOf.get("form-action"), "'none'");
  assert.doesNotMatch(csp, /unsafe|\*/);
  assert.ok(lines.includes("  X-Content-Type-Options: nosniff"));
  assert.ok(lines.includes("  Cache-Control: no-cache, no-transform"));
  assert.throws(
    () => checkPageFrom(checkTemplate, "https://app.example", "x='</script>'"),
    /the script cannot go inside/,
  );
  assert.throws(
    () =>
      checkPageFrom(
        checkTemplate.replace(
          "<script>CHECK_JS</script>",
          "<script>CHECK_JS;</script>",
        ),
        "https://app.example",
        "a;",
      ),
    /^Error: build: check.html should have/,
  );
});

test("the check page is built only with a sitekey as Cloudflare makes them", async () => {
  const out = join(tmpdir(), `almond-check-build-${String(process.pid)}`);
  try {
    for (const key of ['x";alert(1)//', "", "a b", "k".repeat(101)])
      await assert.rejects(
        buildCheck(out, "https://app.example", key),
        /not a Turnstile sitekey/,
        key,
      );
    await buildCheck(out, "https://app.example", "1x00000000000000000000AA");
    const built = readFileSync(join(out, "index.html"), "utf8");
    assert.ok(built.includes('"1x00000000000000000000AA"'), "positive control");
    assert.ok(built.includes('"https://app.example"'));
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("who runs the instance is taken only as plain names and email addresses", () => {
  const good = {
    name: "Almond Example Inc.",
    law: "Province, Country",
    privacy: "privacy@example.app",
    abuse: "abuse@example.app",
  };
  assert.deepEqual(operatorFrom(good), good); // positive control
  for (const bad of [
    undefined,
    "Almond Example Inc.",
    { ...good, extra: "x" },
    { name: good.name, law: good.law, privacy: good.privacy },
    { ...good, name: "<b>Almond</b>" },
    { ...good, name: "Almond\nInc." },
    { ...good, name: " Almond" },
    { ...good, name: "A".repeat(101) },
    { ...good, law: "" },
    { ...good, privacy: "privacy" },
    { ...good, abuse: "abuse@example" },
    { ...good, abuse: "abuse@example.app?subject=x" },
    { ...good, privacy: 42 },
  ])
    assert.throws(
      () => operatorFrom(bad),
      /build: operator/,
      JSON.stringify(bad),
    );
});

test("security.txt says to report privately through the repository, and expires in less than a year (RFC 9116)", () => {
  const now = new Date("2026-12-19T15:30:00Z");
  const expected = [
    "Contact: https://github.com/AlmondTransfer/almondtransfer-lite/security/advisories/new",
    "Expires: 2027-12-18T00:00:00Z",
    "Policy: https://github.com/AlmondTransfer/almondtransfer-lite/security/policy",
    "Preferred-Languages: en",
    "Canonical: https://example.app/.well-known/security.txt",
    "",
  ].join("\n");
  assert.equal(securityTxtFor("https://example.app/any/path", now), expected);
  assert.throws(
    () => securityTxtFor("http://example.app", now),
    /only for an https origin/,
  );
  const out = join(tmpdir(), `security-txt-${String(process.pid)}`);
  try {
    writeSecurityTxt(out, "https://example.app", now);
    assert.equal(
      readFileSync(join(out, ".well-known", "security.txt"), "utf8"),
      expected,
    );
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("the head: the generic one names no address; an instance's adds the preview image, a page's its address", () => {
  assert.ok(pageFrom(template, undefined, "s", "c").includes(GENERIC_HEAD));
  for (const absent of ["og:image", "canonical", "og:url", "ld+json"])
    assert.ok(!GENERIC_HEAD.includes(absent), absent);
  const page = headFor({
    title: 'A "title" <b>&',
    description: "d",
    origin: "https://example.app/x",
    path: "/how",
    data: { text: "</script><script>alert(1)</script>" },
  });
  assert.ok(page.includes("<title>A &quot;title&quot; &lt;b&gt;&amp;</title>"));
  for (const present of [
    '<meta property="og:image" content="https://example.app/og-image.png" />',
    '<meta name="twitter:card" content="summary_large_image" />',
    '<link rel="canonical" href="https://example.app/how" />',
    '<meta property="og:url" content="https://example.app/how" />',
  ])
    assert.ok(page.includes(present), present);
  const data = /<script type="application\/ld\+json">([^]*?)<\/script>/.exec(
    page,
  )?.[1];
  assert.deepEqual(JSON.parse(data ?? ""), {
    text: "</script><script>alert(1)</script>",
  });
  assert.equal(page.split("</script>").length, 2, "one script element ends");
  for (const site of SITE_PAGES)
    assert.ok(site.description.length <= 160, site.path); // search results show about 160
});

test("the instance's files: robots.txt lets every page be read, the sitemap and llms.txt list the instance's pages", () => {
  assert.equal(
    robotsTxtFor("https://example.app"),
    "User-agent: *\nContent-Signal: search=yes, ai-input=yes, ai-train=yes\nAllow: /\n\nSitemap: https://example.app/sitemap.xml\n",
  );
  const now = new Date("2026-12-19T15:30:00Z");
  const locs = (xml: string) =>
    [...xml.matchAll(/<loc>([^<]*)<\/loc><lastmod>2026-12-19<\/lastmod>/g)].map(
      ([, loc]) => loc,
    );
  const all = [
    "https://example.app/",
    "https://example.app/ask",
    "https://example.app/how",
    "https://example.app/faq",
    "https://example.app/terms",
    "https://example.app/privacy",
  ];
  assert.deepEqual(locs(sitemapFor("https://example.app", true, now)), all);
  assert.deepEqual(
    locs(sitemapFor("https://example.app", false, now)),
    all.slice(0, 4),
  );
  assert.ok(
    llmsTxtFor("https://example.app", true).startsWith(
      "# Almond Transfer Lite\n\n> ",
    ),
  );
  assert.ok(
    llmsTxtFor("https://example.app", true).includes(
      "(https://example.app/terms)",
    ),
  );
  assert.ok(
    llmsTxtFor("https://example.app", false).includes(
      "(https://example.app/ask)",
    ),
  ); // positive control
  assert.ok(!llmsTxtFor("https://example.app", false).includes("/terms"));

  const out = join(tmpdir(), `site-files-${String(process.pid)}`);
  try {
    mkdirSync(out, { recursive: true });
    const app = join(out, "app.html");
    writeFileSync(app, pageFrom(template, undefined, "s", "c"));
    writeSiteFiles(out, "https://example.app", undefined, now);
    for (const file of ["robots.txt", "sitemap.xml", "llms.txt"])
      assert.ok(existsSync(join(out, file)), file);
    assert.ok(!existsSync(join(out, ".well-known", "security.txt")));
    const page = readFileSync(app, "utf8");
    assert.equal(page.split('property="og:image"').length, 2);
    assert.ok(!page.includes("canonical")); // a link's page has no address to cite
    assert.throws(() => {
      writeSiteFiles(out, "https://example.app", undefined, now);
    }, /the generic head is not in the page exactly once/);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
