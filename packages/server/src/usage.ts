// DECISIONS D19: usage records. The API writes them in the same transaction as each action (api.ts);
// this reads their totals.
import { rows, sql, type Sql } from "./sql.ts";

export const usageTypes = [
  "request_created",
  "upload_started",
  "upload_completed",
  "download_issued",
  "bytes_deleted",
] as const;
export type UsageType = (typeof usageTypes)[number];

export interface UsageTotal {
  count: number;
  bytes: number;
}

/** Totals per type for the records from `from` (included) to `to` (excluded), in milliseconds. */
export async function usageTotals(
  db: Sql,
  from: number,
  to: number,
): Promise<Record<UsageType, UsageTotal>> {
  const totals = Object.fromEntries(
    usageTypes.map((type) => [type, { count: 0, bytes: 0 }]),
  ) as Record<UsageType, UsageTotal>;
  const found = await rows(
    db,
    sql(
      `SELECT type, count(*) AS count, coalesce(sum(bytes), 0) AS bytes
       FROM usage WHERE at >= ? AND at < ? GROUP BY type`,
      from,
      to,
    ),
  );
  for (const row of found) {
    const type = usageTypes.find((known) => known === row["type"]);
    if (type === undefined) throw new Error("usage: unknown type");
    totals[type] = { count: Number(row["count"]), bytes: Number(row["bytes"]) };
  }
  return totals;
}
