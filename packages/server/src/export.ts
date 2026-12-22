// Saves what is held of a request in a new directory (D73; docs/TAKEDOWN.md), for the
// offline copy and for the police: records.json, with its rows, and each file as it is in the bucket, an
// encrypted age file (FORMAT.md section 4). For scripts/takedown.ts and selfhost/takedown.ts only.
import { createHash } from "node:crypto";
import { createWriteStream, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import { heldKey, objectKey } from "./remove.ts";
import { sql, type Sql } from "./sql.ts";
import type { Storage } from "./storage.ts";

/** Returns how many files it saved. The directory must not exist: nothing is ever written over. */
export async function exportRequest(
  db: Sql,
  storage: Storage,
  id: string,
  directory: string,
): Promise<number> {
  const [requests, files, reports, notices] = await db.batch([
    sql(`SELECT * FROM requests WHERE id = ?`, id),
    sql(`SELECT * FROM files WHERE request_id = ? ORDER BY arrived_at, id`, id),
    sql(`SELECT * FROM reports WHERE request_id = ? ORDER BY at`, id),
    sql(`SELECT email, confirmed_at FROM notices WHERE request_id = ?`, id),
  ]);
  if (!requests?.length) throw new Error("export: no such request");
  mkdirSync(directory, { mode: 0o700 });
  const saved: Record<string, { sha256: string; bytes: number }> = {};
  for (const file of files ?? []) {
    if (file["state"] !== "complete") continue;
    const fileId = String(file["id"]);
    // Under held/ once the sweep has moved it, and under files/ before.
    let response: Response | undefined;
    for (const key of [heldKey(id, fileId), objectKey(id, fileId)]) {
      response = await fetch(await storage.downloadUrl(key, 60 * 60));
      if (response.ok) break;
      await response.body?.cancel();
    }
    if (!response?.ok || !response.body)
      throw new Error(`export: the bucket has no file ${fileId}`);
    const hash = createHash("sha256");
    let bytes = 0;
    await pipeline(
      Readable.fromWeb(response.body as ReadableStream<Uint8Array>),
      async function* (chunks: AsyncIterable<Uint8Array>) {
        for await (const chunk of chunks) {
          hash.update(chunk);
          bytes += chunk.length;
          yield chunk;
        }
      },
      createWriteStream(join(directory, `${fileId}.age`), {
        flags: "wx",
        mode: 0o600,
      }),
    );
    if (bytes !== Number(file["body_size"]))
      throw new Error(`export: file ${fileId} is not whole`);
    saved[fileId] = { sha256: hash.digest("hex"), bytes };
  }
  // Binary values as hexadecimal text.
  const text = JSON.stringify(
    { requests, files, reports, notices, saved },
    (_key, value: unknown) =>
      value instanceof Uint8Array ? Buffer.from(value).toString("hex") : value,
    2,
  );
  writeFileSync(join(directory, "records.json"), `${text}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  return Object.keys(saved).length;
}
