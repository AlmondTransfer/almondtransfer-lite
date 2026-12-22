// Deploys the Worker to a hosted instance (ARCHITECTURE.md, "Hosted infrastructure"). It writes
// wrangler.instance.json from wrangler.jsonc, the instance's values and Terraform's outputs, then applies
// the database's migrations and deploys. With --dry-run it only builds and checks, and changes nothing.
//
//   node scripts/deploy.ts <instance directory> <name> [--dry-run] [--secrets-file <path>]
//
// The instance directory, outside this repository, holds <name>.tfvars.json and <name>.tfstate
// (Terraform's state, after `terraform apply`). Its values: account_id, name, hostname; rate_namespace,
// a whole number from which the four rate-limiting namespaces are numbered (rate_namespace + 1 to 4),
// unique in the account so that no other Worker shares their counts; optionally plan, the instance's own
// per-visitor limits and safeguards (plan.ts, planWith); and optionally alert_from and alert_to, the
// addresses of the safeguards' alerts, which the Worker may send to alert_to only; optionally notify_from,
// the address that emails to people whose files arrived come from (D75): the Worker may then send to
// anyone, from that address only, and its domain must be set up in Cloudflare's Email Sending; and
// optionally the bot check (D54): check_hostname, where its page is served, by a second Worker with only
// that page (<name>-check, deployed first); turnstile_site_key; and turnstile_hostname, the hostname
// Turnstile's replies name, which is check_hostname unless the instance runs on Cloudflare's test keys
// (example.com). Its secret, TURNSTILE_SECRET, goes in the secrets file. And optionally operator, who
// runs the instance, for its terms and privacy notice (D56): name, law, privacy and abuse (addresses);
// it needs alert_from and alert_to. Such an instance also gets a security.txt (D65).
// The pages anyone may land on are drawn into their own files in Playwright's Chromium (D67), which must
// be installed (pnpm exec playwright install chromium).
// CLOUDFLARE_API_TOKEN must be set, except for --dry-run. --secrets-file is a JSON file with
// S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY, and with the bot check TURNSTILE_SECRET, kept outside this
// repository; Cloudflare keeps the secrets once uploaded, so later deploys need not send them again. The
// keys must reach the instance's bucket only: they are refused if they see another.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import ts from "typescript";
import { planWith } from "../packages/server/src/plan.ts";
import { otherBuckets } from "../packages/server/src/setup.ts";
import {
  buildApp,
  buildCheck,
  operatorFrom,
  writeSiteFiles,
} from "../packages/web/build.ts";
import { prerender } from "../packages/web/prerender.ts";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    "dry-run": { type: "boolean", default: false },
    "secrets-file": { type: "string" },
  },
});
const [directory, name] = positionals;
if (directory === undefined || name === undefined || positionals.length !== 2) {
  console.error(
    "usage: node scripts/deploy.ts <instance directory> <name> [--dry-run] [--secrets-file <path>]",
  );
  process.exit(2);
}
if (!values["dry-run"] && !process.env["CLOUDFLARE_API_TOKEN"])
  throw new Error("deploy: CLOUDFLARE_API_TOKEN is not set");

const readJson = (path: string): unknown =>
  JSON.parse(readFileSync(path, "utf8"));
const text = (value: unknown, what: string): string => {
  if (typeof value !== "string" || value === "")
    throw new Error(`deploy: ${what} is missing`);
  return value;
};

const settings = readJson(join(directory, `${name}.tfvars.json`)) as Record<
  string,
  unknown
>;
const accountId = text(settings["account_id"], "account_id");
const hostname = text(settings["hostname"], "hostname");
if (settings["name"] !== name)
  throw new Error(
    `deploy: ${name}.tfvars.json names ${String(settings["name"])}`,
  );

const state = readJson(join(directory, `${name}.tfstate`)) as {
  outputs?: Record<string, { value?: unknown }>;
};
const output = (key: string) =>
  text(
    state.outputs?.[key]?.value,
    `Terraform output ${key} (run terraform apply)`,
  );

const parsed = ts.parseConfigFileTextToJson(
  "wrangler.jsonc",
  readFileSync("wrangler.jsonc", "utf8"),
);
if (parsed.error) throw new Error("deploy: wrangler.jsonc does not parse");
const base = parsed.config as {
  $schema: string;
  compatibility_date: string;
  d1_databases: Record<string, unknown>[];
  vars: Record<string, string>;
  ratelimits: { name: string; simple: { period: number } }[];
};
const [database] = base.d1_databases;
if (!database || base.d1_databases.length !== 1)
  throw new Error("deploy: wrangler.jsonc should have one database");

// The rate-limiting bindings carry the instance's plan: RATE_API counts plan.rates.api, and so on.
const planSetting = settings["plan"];
const plan = planWith(
  planSetting === undefined ? undefined : JSON.stringify(planSetting),
);
const namespace = settings["rate_namespace"];
if (
  typeof namespace !== "number" ||
  !Number.isSafeInteger(namespace) ||
  namespace < 0
)
  throw new Error("deploy: rate_namespace is missing");
const kinds = Object.keys(plan.rates);
if (base.ratelimits.length !== kinds.length)
  throw new Error("deploy: wrangler.jsonc should have one rate limit a kind");
const ratelimits = base.ratelimits.map((binding) => {
  const kind = binding.name.replace(/^RATE_/, "").toLowerCase();
  const index = kinds.indexOf(kind);
  if (index < 0) throw new Error(`deploy: ${binding.name} is not a kind`);
  return {
    ...binding,
    namespace_id: String(namespace + index + 1),
    simple: {
      ...binding.simple,
      limit: plan.rates[kind as keyof typeof plan.rates],
    },
  };
});

// The bot check: all of its settings, or none.
const HOSTNAME =
  /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const checkHostname = settings["check_hostname"];
const check =
  checkHostname === undefined
    ? undefined
    : {
        hostname: text(checkHostname, "check_hostname"),
        siteKey: text(settings["turnstile_site_key"], "turnstile_site_key"),
        replies: text(
          settings["turnstile_hostname"] ?? checkHostname,
          "turnstile_hostname",
        ),
      };
if (check === undefined && settings["turnstile_site_key"] !== undefined)
  throw new Error("deploy: turnstile_site_key needs check_hostname");
if (check && (!HOSTNAME.test(check.hostname) || check.hostname === hostname))
  throw new Error("deploy: check_hostname must be a hostname of its own");

const alertFrom = settings["alert_from"];
const alertTo = settings["alert_to"];
if ((alertFrom === undefined) !== (alertTo === undefined))
  throw new Error("deploy: give both alert_from and alert_to, or neither");
// Who runs the instance, for its terms and privacy notice (D56). The notice says reports are emailed.
const operator =
  settings["operator"] === undefined
    ? undefined
    : operatorFrom(settings["operator"]);
if (operator && alertTo === undefined)
  throw new Error("deploy: operator needs alert_from and alert_to");
const notifyFrom =
  settings["notify_from"] === undefined
    ? undefined
    : text(settings["notify_from"], "notify_from");
const sendEmail = [
  ...(alertFrom === undefined
    ? []
    : [{ name: "ALERTS", destination_address: text(alertTo, "alert_to") }]),
  ...(notifyFrom === undefined
    ? []
    : [{ name: "MAIL", allowed_sender_addresses: [notifyFrom] }]),
];

const config = {
  ...base,
  ...(sendEmail.length > 0 && { send_email: sendEmail }),
  name,
  account_id: accountId,
  routes: [{ pattern: hostname, custom_domain: true }],
  ratelimits,
  d1_databases: [
    {
      ...database,
      database_name: output("database_name"),
      database_id: output("database_id"),
    },
  ],
  vars: {
    ...base.vars,
    S3_ENDPOINT: output("s3_endpoint"),
    S3_BUCKET: output("bucket"),
    ...(check && { TURNSTILE_HOSTNAME: check.replies }),
    ...(planSetting === undefined ? {} : { PLAN: JSON.stringify(planSetting) }),
    ...(alertFrom === undefined
      ? {}
      : {
          ALERT_FROM: text(alertFrom, "alert_from"),
          ALERT_TO: text(alertTo, "alert_to"),
        }),
    ...(notifyFrom !== undefined && {
      MAIL_FROM: notifyFrom,
      APP_ORIGIN: `https://${hostname}`,
    }),
  },
};
const secretsFile = values["secrets-file"];
if (secretsFile !== undefined) {
  const secrets = readJson(secretsFile) as Record<string, unknown>;
  if (check) text(secrets["TURNSTILE_SECRET"], "TURNSTILE_SECRET");
  else if (secrets["TURNSTILE_SECRET"] !== undefined)
    throw new Error("deploy: TURNSTILE_SECRET needs check_hostname");
  const bucket = output("bucket");
  const others = await otherBuckets({
    endpoint: output("s3_endpoint"),
    region: base.vars["S3_REGION"] ?? "auto",
    bucket,
    accessKeyId: text(secrets["S3_ACCESS_KEY_ID"], "S3_ACCESS_KEY_ID"),
    secretAccessKey: text(
      secrets["S3_SECRET_ACCESS_KEY"],
      "S3_SECRET_ACCESS_KEY",
    ),
  });
  if (others > 0)
    throw new Error(
      `deploy: the bucket keys can see ${String(others)} other bucket(s); make keys for ${bucket} only`,
    );
  console.log(`deploy: the bucket keys read ${bucket} and see no other bucket`);
}

// The pages, allowed to reach this instance's bucket and nothing else but their own origin, and to frame
// the check page's. Cloudflare serves the pages, the check page and R2 with post-quantum key exchange
// (D61), which pnpm test:deployed checks.
await buildApp(
  "packages/web/dist",
  output("s3_endpoint"),
  check && `https://${check.hostname}`,
  operator,
  true,
  notifyFrom !== undefined,
);
console.log(`deploy: built the pages for ${output("s3_endpoint")}`);
// The pages anyone may land on, drawn into their own files, and the instance's own files: robots.txt,
// the sitemap, llms.txt and, with an operator, security.txt (D65, D67). Needs Playwright's Chromium.
await prerender(
  "packages/web/dist",
  `https://${hostname}`,
  operator !== undefined,
);
writeSiteFiles("packages/web/dist", `https://${hostname}`, operator);
console.log("deploy: drew the pages, and wrote the site's own files");
if (check) {
  await buildCheck(
    "packages/web/dist-check",
    `https://${hostname}`,
    check.siteKey,
  );
  // A Worker with nothing but the check page and its headers: no code of ours runs there.
  const checkConfig = {
    $schema: base.$schema,
    name: `${name}-check`,
    account_id: accountId,
    compatibility_date: base.compatibility_date,
    assets: { directory: "packages/web/dist-check" },
    routes: [{ pattern: check.hostname, custom_domain: true }],
    workers_dev: false,
    preview_urls: false,
    observability: { enabled: false },
  };
  writeFileSync(
    "wrangler.check.json",
    JSON.stringify(checkConfig, null, 2) + "\n",
  );
  console.log(
    `deploy: the check page for https://${hostname}, at ${check.hostname}`,
  );
}

// Next to wrangler.jsonc, so that its relative paths still hold. Ignored by git.
writeFileSync("wrangler.instance.json", JSON.stringify(config, null, 2) + "\n");
console.log(`deploy: wrangler.instance.json for ${name} at ${hostname}`);

const wrangler = (config: string, ...args: string[]) => {
  const result = spawnSync(
    process.execPath,
    ["node_modules/wrangler/bin/wrangler.js", ...args, "--config", config],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        CLOUDFLARE_ACCOUNT_ID: accountId,
        WRANGLER_SEND_METRICS: "false",
      },
    },
  );
  if (result.status !== 0)
    throw new Error(`deploy: wrangler ${args[0] ?? ""} failed`);
};

// The check page first, so that the app never frames a page that is not there yet.
const app = "wrangler.instance.json";
if (values["dry-run"]) {
  if (check) wrangler("wrangler.check.json", "deploy", "--dry-run");
  wrangler(app, "deploy", "--dry-run");
} else {
  if (check) wrangler("wrangler.check.json", "deploy");
  wrangler(app, "d1", "migrations", "apply", "DB", "--remote");
  wrangler(
    app,
    "deploy",
    ...(secretsFile === undefined ? [] : ["--secrets-file", secretsFile]),
  );
}
