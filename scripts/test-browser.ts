// Runs Playwright with the arguments given, against a throwaway Garage whose buckets allow the test
// page's origin (scripts/garage.ts). Playwright then starts the app's Node server on that origin with the
// Garage settings (playwright.config.ts).
//
// The server serves the app, built here to reach this Garage, plus the transfer test page
// (transfer-test/), so that the page loads from a server as the app does: Chromium treats a page that Playwright makes up as public, and
// refuses its requests to a bucket on this machine (Local Network Access).
//
// A second server runs the app as a deploy builds it, with the bot check on (D54) and its pages drawn
// into their own files (D67), with Cloudflare's test keys:
// its check page is served to requests for localhost, another origin on the same server. A second check
// page, with the test sitekey that always fails, is built for tests to serve in its place.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { buildApp, buildCheck } from "../packages/web/build.ts";
import { prerender } from "../packages/web/prerender.ts";
import { OPERATOR } from "../tests/browser/operator.ts";
import { startGarage } from "./garage.ts";

const ORIGIN = "http://127.0.0.1:4173"; // the origins in playwright.config.ts
const CHECKED = "http://127.0.0.1:4174";
const CHECK = "http://localhost:4174";
// Cloudflare's test sitekeys (developers.cloudflare.com/turnstile/troubleshooting/testing).
const PASSES = "1x00000000000000000000AA";
const FAILS = "2x00000000000000000000AB";

const cli = createRequire(import.meta.url).resolve("@playwright/test/cli");
const garage = await startGarage([ORIGIN, CHECKED]);
const pages = mkdtempSync(join(tmpdir(), "almond-browser-test-"));
const checked = mkdtempSync(join(tmpdir(), "almond-browser-checked-"));
let status: number;
try {
  await buildApp(pages, garage.env["S3_ENDPOINT"]);
  // The hosted instance as scripts/deploy.ts builds it: the check, an operator, post-quantum TLS, emails.
  await buildApp(
    join(checked, "app"),
    garage.env["S3_ENDPOINT"],
    CHECK,
    OPERATOR,
    true,
    true,
  );
  // Its pages anyone may land on drawn into their own files, as a deploy draws them (D67).
  await prerender(join(checked, "app"), CHECKED, true);
  await buildCheck(join(checked, "check"), CHECKED, PASSES);
  await buildCheck(join(checked, "check-fails"), CHECKED, FAILS);
  mkdirSync(join(pages, "transfer-test"));
  await build({
    entryPoints: ["packages/client/test/browser/transfer-page.ts"],
    outfile: join(pages, "transfer-test", "run.js"),
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2023",
    logLevel: "warning",
  });
  writeFileSync(
    join(pages, "transfer-test", "index.html"),
    `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src 'self' ${garage.env["S3_ENDPOINT"] ?? ""}"><script type="module" src="/transfer-test/run.js"></script>`,
  );
  const result = spawnSync(
    process.execPath,
    [cli, "test", ...process.argv.slice(2)],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        ...garage.env,
        STATIC_DIR: pages,
        CHECKED_STATIC_DIR: join(checked, "app"),
        CHECKED_CHECK_DIR: join(checked, "check"),
        CHECK_FAILS_DIR: join(checked, "check-fails"),
      },
    },
  );
  status = result.status ?? 1;
} finally {
  garage.stop();
  rmSync(pages, { recursive: true, force: true });
  rmSync(checked, { recursive: true, force: true });
}
process.exit(status);
