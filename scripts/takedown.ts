// Takes a request down on a hosted instance (docs/TAKEDOWN.md), through Cloudflare's D1 API:
//
//   node scripts/takedown.ts <instance directory> <name> <request link or id> [--status]
//
// The instance directory is deploy.ts's. CLOUDFLARE_API_TOKEN must be set, with D1 edit rights in the
// instance's account. Every use of the request ends at once, and within a minute or two the instance's
// sweep removes its files from the bucket. With --status it changes nothing and says where the request
// stands. It prints only the request's id.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Row, Statement } from "../packages/server/src/sql.ts";
import {
  requestIdFrom,
  statusLine,
  statusStatement,
  takedownArgs,
  takedownStatements,
} from "../packages/server/src/takedown.ts";

const { positionals, status } = takedownArgs(process.argv.slice(2));
const [directory, name, link] = positionals;
if (
  directory === undefined ||
  name === undefined ||
  link === undefined ||
  positionals.length !== 3
) {
  console.error(
    "usage: node scripts/takedown.ts <instance directory> <name> <request link or id> [--status]",
  );
  process.exit(2);
}
const token = process.env["CLOUDFLARE_API_TOKEN"];
if (!token) throw new Error("takedown: CLOUDFLARE_API_TOKEN is not set");
const id = requestIdFrom(link);

const readJson = (path: string): unknown =>
  JSON.parse(readFileSync(path, "utf8"));
const text = (value: unknown, what: string): string => {
  if (typeof value !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(value))
    throw new Error(`takedown: ${what} is missing`);
  return value;
};
const settings = readJson(join(directory, `${name}.tfvars.json`)) as Record<
  string,
  unknown
>;
if (settings["name"] !== name)
  throw new Error(
    `takedown: ${name}.tfvars.json names ${String(settings["name"])}`,
  );
const accountId = text(settings["account_id"], "account_id");
const state = readJson(join(directory, `${name}.tfstate`)) as {
  outputs?: Record<string, { value?: unknown }>;
};
const databaseId = text(
  state.outputs?.["database_id"]?.value,
  "Terraform output database_id (run terraform apply)",
);

/** D1's API takes each value as text. */
const body = (statements: Statement[]) =>
  JSON.stringify({
    batch: statements.map((statement) => ({
      sql: statement.text,
      params: statement.params.map((value) => {
        if (typeof value !== "string")
          throw new Error("takedown: a value is not text");
        return value;
      }),
    })),
  });

const statements = [
  ...(status ? [] : takedownStatements(id, Date.now())),
  statusStatement(id),
];
const response = await fetch(
  `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`,
  {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: body(statements),
  },
);
const reply = (await response.json()) as {
  success?: boolean;
  errors?: { message?: string }[];
  result?: { success?: boolean; results?: Row[] }[];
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
console.log(statusLine(id, results.at(-1)?.results?.[0]));
