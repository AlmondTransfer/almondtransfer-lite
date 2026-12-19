// The metadata interface over node:sqlite, for self-hosting and tests. Cloudflare D1 applies the same
// migrations with its own tool.
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import type { Row, Sql } from "./sql.ts";

const migrations = fileURLToPath(new URL("../migrations/", import.meta.url));

export interface SqliteDatabase extends Sql {
  close(): void;
}

/** Opens (or creates) the database at `path` and applies any migration it has not seen. A write waits
 * up to 5 seconds for another process's, such as selfhost/takedown.ts's, to finish. */
export function openSqlite(path: string): SqliteDatabase {
  const db = new DatabaseSync(path, { timeout: 5000 });
  db.exec("PRAGMA foreign_keys = ON");
  migrate(db);
  return {
    batch(statements) {
      // node:sqlite is synchronous, so nothing else runs between BEGIN and COMMIT.
      db.exec("BEGIN IMMEDIATE");
      try {
        const results = statements.map(
          (statement) =>
            db.prepare(statement.text).all(...statement.params) as Row[],
        );
        db.exec("COMMIT");
        return Promise.resolve(results);
      } catch (error) {
        db.exec("ROLLBACK");
        return Promise.reject(
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    },
    close() {
      db.close();
    },
  };
}

function migrate(db: DatabaseSync): void {
  const row = db.prepare("PRAGMA user_version").get() as {
    user_version: number;
  };
  const files = readdirSync(migrations)
    .filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/.test(name))
    .sort();
  files.forEach((name, index) => {
    const version = index + 1;
    if (Number(name.slice(0, 4)) !== version)
      throw new Error(
        `migrations: expected number ${String(version)}: ${name}`,
      );
    if (version <= row.user_version) return;
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(readFileSync(migrations + name, "utf8"));
      db.exec(`PRAGMA user_version = ${String(version)}`);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  });
}
