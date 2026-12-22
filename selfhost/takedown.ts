// What the people who run this instance do about a reported link (docs/TAKEDOWN.md). On the machine
// running it:
//
//   docker compose exec almondtransfer node selfhost/takedown.ts <link or id> [action]
//
// With no action it takes the link down: every use ends at once, and within a minute the app's sweep
// removes its files from the bucket. The actions are in packages/server/src/takedown.ts. It prints only
// the link's id, never what follows # in it.
import { exportRequest } from "../packages/server/src/export.ts";
import { defaultPlan } from "../packages/server/src/plan.ts";
import { openSqlite } from "../packages/server/src/sqlite.ts";
import { s3Storage } from "../packages/server/src/storage.ts";
import {
  ACTIONS_HELP,
  requestIdFrom,
  takeAction,
  takedownArgs,
} from "../packages/server/src/takedown.ts";
import { bucketConfig } from "./setup.ts";

const asked = takedownArgs(process.argv.slice(2));
const [link] = asked?.positionals ?? [];
if (
  asked === undefined ||
  link === undefined ||
  asked.positionals.length !== 1
) {
  console.error(
    `usage: node selfhost/takedown.ts <link or id> [action]\n${ACTIONS_HELP}`,
  );
  process.exit(2);
}
const id = requestIdFrom(link);
const db = openSqlite(process.env["DATABASE"] ?? "/data/almondtransfer.sqlite");
try {
  console.log(await takeAction(db, id, asked, Date.now(), defaultPlan));
  if (asked.action === "--export") {
    const files = await exportRequest(
      db,
      s3Storage(bucketConfig()),
      id,
      asked.value,
    );
    console.log(`saved its records and ${String(files)} files`);
  }
} finally {
  db.close();
}
