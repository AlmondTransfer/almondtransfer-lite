// Starts the Docker image (docs/SELF-HOSTING.md): its storage (Garage) unless a bucket elsewhere is set,
// HTTPS (Caddy), and the app, which only Caddy reaches. If any of them stops, everything stops, and Docker
// starts it again. Settings:
//   DOMAIN         the app at https://DOMAIN, its files at https://files.DOMAIN
//   S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY
//                  a bucket elsewhere, such as Cloudflare R2, instead of the image's own storage
//   PLAN           this instance's own limits (packages/server/src/plan.ts, planWith)
//   MAIL_URL, MAIL_KEY, MAIL_FROM
//                  a service that sends email, for people who ask to be told when files arrive
//                  (packages/server/src/main.ts)
//   APP_ADDRESS, FILES_ADDRESS
//                  other https addresses than DOMAIN's, such as https://localhost:8443 for a test
// Everything kept is in /data: the database, the keys, the files and the certificates.
import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  BUCKET,
  GARAGE_REGION,
  GARAGE_S3,
  secrets,
  setUpGarage,
} from "./setup.ts";

/** The bucket address the image's page is built with (Dockerfile), replaced here by the real one. */
const PLACEHOLDER = "https://bucket.invalid";
const PAGES = "/app/packages/web/dist";
const SERVED = "/tmp/www";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const env = (name: string) => process.env[name] ?? "";

/** An https origin with a plain host name, as Caddy's site address and the page's policy take it. */
function httpsOrigin(value: string, name: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    fail(`${name}: not an address: ${value}`);
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== "" ||
    !/^[a-z0-9.-]+$/.test(url.hostname)
  )
    fail(`${name} must be an https address such as https://example.com`);
  return url;
}

function domain(): string {
  const value = env("DOMAIN").toLowerCase();
  if (
    !/^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/.test(
      value,
    )
  )
    fail("DOMAIN must be a domain name such as example.com, without https://");
  return value;
}

/** The pages (index.html and app.html), their policy naming `bucket`: the only change to what the image
 * was built with. */
function servePages(bucket: string): void {
  cpSync(PAGES, SERVED, { recursive: true });
  const pages = readdirSync(PAGES).filter((file) => file.endsWith(".html"));
  if (!pages.includes("index.html") || !pages.includes("app.html"))
    fail("the image's pages are not as built: rebuild the image");
  for (const file of pages) {
    const page = readFileSync(`${PAGES}/${file}`, "utf8");
    const parts = page.split(PLACEHOLDER);
    if (
      parts.length !== 2 ||
      !page.includes(`connect-src 'self' ${PLACEHOLDER};`)
    )
      fail("the image's pages are not as built: rebuild the image");
    writeFileSync(`${SERVED}/${file}`, parts.join(bucket));
  }
}

const children: ChildProcess[] = [];
const running = (child: ChildProcess) =>
  child.exitCode === null && child.signalCode === null;
let ending: number | undefined;
/** Stops every program, then the container: at once when they have all ended, or after 5 seconds. */
function end(code: number): void {
  ending ??= code;
  for (const child of children.filter(running)) child.kill("SIGTERM");
  if (!children.some(running)) process.exit(ending);
  setTimeout(() => process.exit(ending), 5000);
}
function run(name: string, command: string, args: string[], extra = {}): void {
  // Each program gets only the settings it needs: none of the app's keys.
  const child = spawn(command, args, {
    stdio: ["ignore", "inherit", "inherit"],
    env: { PATH: env("PATH"), HOME: "/tmp", ...extra },
  });
  children.push(child);
  child.on("exit", (code, signal) => {
    if (ending === undefined)
      console.error(`${name} stopped (${String(code ?? signal)})`);
    end(ending ?? 1);
  });
}
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.on(signal, () => {
    end(0);
  });

const app = httpsOrigin(
  env("APP_ADDRESS") || `https://${domain()}`,
  "APP_ADDRESS",
);
const own = env("S3_ENDPOINT") !== "";
let caddyfile = "/app/selfhost/Caddyfile.app";
let filesSite = "";

if (own) {
  const bucket = new URL(env("S3_ENDPOINT"));
  if (bucket.protocol !== "https:") fail("S3_ENDPOINT must be https");
  servePages(bucket.origin);
} else {
  const files = httpsOrigin(
    env("FILES_ADDRESS") || `https://files.${domain()}`,
    "FILES_ADDRESS",
  );
  if (files.origin === app.origin)
    fail("the files need an address of their own");
  secrets();
  // Request logs would hold visitors' addresses: Garage logs only warnings.
  run("storage", "garage", ["-c", "/app/selfhost/garage.toml", "server"], {
    RUST_LOG: "garage=warn",
  });
  const key = await setUpGarage(app.origin).catch((error: unknown) =>
    fail(
      `storage: ${error instanceof Error ? error.message : "set-up failed"}`,
    ),
  );
  Object.assign(process.env, {
    S3_ENDPOINT: GARAGE_S3,
    S3_PUBLIC_ENDPOINT: files.origin,
    S3_REGION: GARAGE_REGION,
    S3_BUCKET: BUCKET,
    S3_ACCESS_KEY_ID: key.accessKeyId,
    S3_SECRET_ACCESS_KEY: key.secretAccessKey,
  });
  servePages(files.origin);
  caddyfile = "/app/selfhost/Caddyfile";
  filesSite = files.host;
  console.log(`storage: ready at ${files.origin}`);
}

Object.assign(process.env, {
  HOST: "127.0.0.1",
  PORT: "8080",
  TRUST_PROXY: "1",
  DATABASE: "/data/almondtransfer.sqlite",
  STATIC_DIR: SERVED,
  ...(env("MAIL_URL") !== "" && { APP_ORIGIN: app.origin }),
});
await import("../packages/server/src/main.ts");

run(
  "https",
  "caddy",
  ["run", "--config", caddyfile, "--adapter", "caddyfile"],
  {
    APP_SITE: app.host,
    FILES_SITE: filesSite,
    XDG_DATA_HOME: "/data",
    XDG_CONFIG_HOME: "/tmp",
  },
);
console.log(`ready at ${app.origin}`);
