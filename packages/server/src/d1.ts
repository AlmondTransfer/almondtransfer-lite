// The metadata interface over Cloudflare D1. D1 runs a batch as one transaction: if a statement fails,
// none of the batch is applied. The same migrations apply, through wrangler (packages/server/migrations).

import type { Row, Sql, SqlValue } from "./sql.ts";

/** The parts of D1's binding used here. */
export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch(
    statements: D1PreparedStatement[],
  ): Promise<{ results: Record<string, unknown>[] }[]>;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
}

export function d1Sql(db: D1Database): Sql {
  return {
    async batch(statements) {
      // D1 refuses an empty batch.
      if (statements.length === 0) return [];
      const results = await db.batch(
        statements.map((statement) =>
          db.prepare(statement.text).bind(...statement.params),
        ),
      );
      return results.map((result) => result.results.map(toRow));
    },
  };
}

// D1 returns a BLOB as an array of numbers; the API works with Uint8Array, as node:sqlite returns it.
function toRow(raw: Record<string, unknown>): Row {
  const row: Row = {};
  for (const [name, value] of Object.entries(raw))
    row[name] = Array.isArray(value)
      ? Uint8Array.from(value as number[])
      : (value as SqlValue);
  return row;
}
