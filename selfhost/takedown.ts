// Takes a request down on this instance (docs/TAKEDOWN.md). On the machine running it:
//
//   docker compose exec almondtransfer node selfhost/takedown.ts <request link or id> [--status]
//
// Every use of the request ends at once, and within a minute the app's sweep removes its files from the
// bucket. With --status it changes nothing and says where the request stands. It prints only the
// request's id.
import { rows } from "../packages/server/src/sql.ts";
import { openSqlite } from "../packages/server/src/sqlite.ts";
import {
  requestIdFrom,
  statusLine,
  statusStatement,
  takedownArgs,
  takedownStatements,
} from "../packages/server/src/takedown.ts";

const { positionals, status } = takedownArgs(process.argv.slice(2));
const [link] = positionals;
if (link === undefined || positionals.length !== 1) {
  console.error(
    "usage: node selfhost/takedown.ts <request link or id> [--status]",
  );
  process.exit(2);
}
const id = requestIdFrom(link);
const db = openSqlite(process.env["DATABASE"] ?? "/data/almondtransfer.sqlite");
try {
  if (!status) await db.batch(takedownStatements(id, Date.now()));
  console.log(statusLine(id, (await rows(db, statusStatement(id)))[0]));
} finally {
  db.close();
}
