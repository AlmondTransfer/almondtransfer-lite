// What the operator of a hosted instance does about a reported link (docs/TAKEDOWN.md), through
// Cloudflare's D1 API:
//
//   node scripts/takedown.ts <instance directory> <name> <link or id> [action]
//
// With no action it takes the link down: every use ends at once, and within a minute or two the
// instance's sweep removes its files from the bucket. The actions are in packages/server/src/takedown.ts.
// The instance directory is deploy.ts's. CLOUDFLARE_API_TOKEN must be set, with D1 edit rights in the
// instance's account; --export also needs S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY, the bucket's keys.
// It prints only the link's id, never what follows # in it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { exportRequest } from "../packages/server/src/export.ts";
import { defaultPlan } from "../packages/server/src/plan.ts";
import type { Row, Sql } from "../packages/server/src/sql.ts";
import { s3Storage } from "../packages/server/src/storage.ts";
import {
  ACTIONS_HELP,
  requestIdFrom,
  takeAction,
  takedownArgs,
} from "../packages/server/src/takedown.ts";

const asked = takedownArgs(process.argv.slice(2));
const [directory, name, link] = asked?.positionals ?? [];
if (
  asked === undefined ||
  directory === undefined ||
  name === undefined ||
  link === undefined ||
  asked.positionals.length !== 3
) {
  console.error(
    `usage: node scripts/takedown.ts <instance directory> <name> <link or id> [action]\n${ACTIONS_HELP}`,
  );
  process.exit(2);
}
const token = process.env["CLOUDFLARE_API_TOKEN"];
if (!token) throw new Error("takedown: CLOUDFLARE_API_TOKEN is not set");
const id = requestIdFrom(link);

const readJson = (path: string): unknown =>
  JSON.parse(readFileSync(path, "utf8"));
const settings = readJson(join(directory, `${name}.tfvars.json`)) as Record<
  string,
  unknown
>;
if (settings["name"] !== name)
  throw new Error(
    `takedown: ${name}.tfvars.json names ${String(settings["name"])}`,
  );
const state = readJson(join(directory, `${name}.tfstate`)) as {
  outputs?: Record<string, { value?: unknown }>;
};
const text = (value: unknown, what: string, shape = /^[A-Za-z0-9-]{1,64}$/) => {
  if (typeof value !== "string" || !shape.test(value))
    throw new Error(`takedown: ${what} is missing`);
  return value;
};
const output = (key: string, shape?: RegExp) =>
  text(
    state.outputs?.[key]?.value,
    `Terraform output ${key} (run terraform apply)`,
    shape,
  );
const accountId = text(settings["account_id"], "account_id");
const databaseId = output("database_id");

/** The database through D1's API, which takes each value as text and answers a BLOB as numbers. */
const db: Sql = {
  async batch(statements) {
    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          batch: statements.map((statement) => ({
            sql: statement.text,
            params: statement.params.map((value) => {
              if (typeof value !== "string")
                throw new Error("takedown: a value is not text");
              return value;
            }),
          })),
        }),
      },
    );
    const reply = (await response.json()) as {
      success?: boolean;
      errors?: { message?: string }[];
      result?: { success?: boolean; results?: Record<string, unknown>[] }[];
    };
    const results = reply.result ?? [];
    if (
      !response.ok ||
      reply.success !== true ||
      results.length !== statements.length ||
      !results.every((result) => result.success === true)
    )
      throw new Error(
        `takedown: Cloudflare answered ${String(response.status)}: ${(reply.errors ?? []).map((error) => String(error.message)).join("; ")}`,
      );
    return results.map((result) =>
      (result.results ?? []).map(
        (row) =>
          Object.fromEntries(
            Object.entries(row).map(([key, value]) => [
              key,
              Array.isArray(value) ? Uint8Array.from(value as number[]) : value,
            ]),
          ) as Row,
      ),
    );
  },
};

console.log(await takeAction(db, id, asked, Date.now(), defaultPlan));
if (asked.action === "--export") {
  const key = (variable: string) => {
    const value = process.env[variable];
    if (!value) throw new Error(`takedown: ${variable} is not set`);
    return value;
  };
  const storage = s3Storage({
    endpoint: output("s3_endpoint", /^https:\/\/[a-z0-9.-]+$/),
    region: "auto",
    bucket: output("bucket"),
    accessKeyId: key("S3_ACCESS_KEY_ID"),
    secretAccessKey: key("S3_SECRET_ACCESS_KEY"),
  });
  const files = await exportRequest(db, storage, id, asked.value);
  console.log(`saved its records and ${String(files)} files`);
}
