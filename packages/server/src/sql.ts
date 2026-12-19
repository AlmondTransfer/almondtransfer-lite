// The metadata interface: SQLite, either a file through node:sqlite (self-hosted) or Cloudflare D1.
// One operation, a batch, because D1 offers transactions only as batches.

export type SqlValue = string | number | null | Uint8Array;
export type Row = Record<string, SqlValue>;

export interface Statement {
  readonly text: string;
  readonly params: readonly SqlValue[];
}

export const sql = (text: string, ...params: SqlValue[]): Statement => ({
  text,
  params,
});

export interface Sql {
  /** Runs the statements in one transaction, all or none, and returns each one's rows. */
  batch(statements: readonly Statement[]): Promise<Row[][]>;
}

/** The rows of one statement. */
export async function rows(db: Sql, statement: Statement): Promise<Row[]> {
  const [result] = await db.batch([statement]);
  return result ?? [];
}
