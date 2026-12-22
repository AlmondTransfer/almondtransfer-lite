// Runs the app on Node (self-hosting, and the browser tests). Settings come from the environment:
//   S3_ENDPOINT, S3_REGION (default "auto"), S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY
//   S3_PUBLIC_ENDPOINT  where browsers reach the bucket, if not at S3_ENDPOINT (storage.ts)
//   DATABASE     SQLite file (default almondtransfer.sqlite; ":memory:" keeps nothing)
//   STATIC_DIR   the built app (default packages/web/dist)
//   HOST, PORT   where to listen (default 127.0.0.1:8080)
//   TRUST_PROXY  "1" when a proxy in front sets X-Forwarded-For: limits then count its last address
//   PLAN         this instance's own per-visitor limits and safeguards, as JSON (plan.ts, planWith)
//   The bot check (D54), optional: TURNSTILE_SECRET and TURNSTILE_HOSTNAME (the check page's hostname,
//   which Turnstile reports), and CHECK_HOST (the Host header of requests for the check page) with
//   CHECK_DIR (the built check page, default packages/web/dist-check)
//   Emails to people whose files arrived (notices.ts, D75), optional, all four or none: MAIL_URL, a
//   service that takes a POST of JSON with from, to, subject, text and html, such as Resend's
//   (https://api.resend.com/emails); MAIL_KEY, its key, sent as a bearer token; MAIL_FROM, the sender's
//   address; and APP_ORIGIN, the app's own address, for the links in them
// It logs each API call's method, path and status: never a body, a query string or an address. Every
// minute it runs the sweep (sweep.ts).
import { createServer } from "node:http";
import { humanCheck } from "./human.ts";
import { appOrigin, httpMail, type Mail } from "./mail.ts";
import { nodeHandler, pathOf } from "./node.ts";
import { planWith } from "./plan.ts";
import { openSqlite } from "./sqlite.ts";
import { s3Storage } from "./storage.ts";
import { memoryLimiter } from "./rate.ts";
import { sweep } from "./sweep.ts";
import type { Deps } from "./api.ts";

/** Files the sweep removes in one run. */
const SWEEP_BATCH = 200;

function setting(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined || value === "") {
    console.error(`${name} is not set`);
    process.exit(1);
  }
  return value;
}

const plan = planWith(process.env["PLAN"]);
const publicEndpoint = process.env["S3_PUBLIC_ENDPOINT"];
const human = humanCheck(
  process.env["TURNSTILE_SECRET"],
  process.env["TURNSTILE_HOSTNAME"],
);
const MAIL = ["MAIL_URL", "MAIL_KEY", "MAIL_FROM", "APP_ORIGIN"] as const;
const mail: Mail | undefined = MAIL.some((name) => process.env[name])
  ? {
      origin: appOrigin(setting("APP_ORIGIN")),
      send: httpMail(
        setting("MAIL_URL"),
        setting("MAIL_KEY"),
        setting("MAIL_FROM"),
      ),
    }
  : undefined;
const checkHost = process.env["CHECK_HOST"];
const deps: Deps = {
  ...(human && { human }),
  ...(mail && { mail }),
  db: openSqlite(setting("DATABASE", "almondtransfer.sqlite")),
  storage: s3Storage({
    endpoint: setting("S3_ENDPOINT"),
    region: setting("S3_REGION", "auto"),
    bucket: setting("S3_BUCKET"),
    accessKeyId: setting("S3_ACCESS_KEY_ID"),
    secretAccessKey: setting("S3_SECRET_ACCESS_KEY"),
    ...(publicEndpoint && { publicEndpoint }),
  }),
  plan,
  now: Date.now,
  limiter: memoryLimiter(plan.rates, Date.now),
  onError: (error) => {
    console.error(
      error instanceof Error ? `${error.name}: ${error.message}` : "error",
    );
  },
  alert: (subject, text) => {
    console.log(`alert: ${subject}\n${text}`);
    return Promise.resolve();
  },
};
const handler = nodeHandler(
  deps,
  setting("STATIC_DIR", "packages/web/dist"),
  process.env["TRUST_PROXY"] === "1",
  checkHost
    ? {
        host: checkHost.toLowerCase(),
        dir: setting("CHECK_DIR", "packages/web/dist-check"),
      }
    : undefined,
);

// One run at a time: a run still going when the next is due makes it wait for the next minute.
let sweeping = false;
setInterval(() => {
  if (sweeping) return;
  sweeping = true;
  sweep(deps, SWEEP_BATCH)
    .then(({ removed, failed }) => {
      if (removed + failed > 0)
        console.log(
          `sweep: removed ${String(removed)}, failed ${String(failed)}`,
        );
    })
    .catch(deps.onError ?? (() => undefined))
    .finally(() => {
      sweeping = false;
    });
}, 60_000);

const server = createServer((message, out) => {
  const path = pathOf(message);
  if (path?.startsWith("/api/"))
    out.on("finish", () => {
      console.log(`${message.method ?? ""} ${path} ${String(out.statusCode)}`);
    });
  handler(message, out);
});
const host = setting("HOST", "127.0.0.1");
const port = Number(setting("PORT", "8080"));
server.listen(port, host, () => {
  console.log(`listening on http://${host}:${String(port)}`);
});
