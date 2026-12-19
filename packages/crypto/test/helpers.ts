// Shared test helpers: streams and the age command-line tool.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** A stream of `bytes` in pieces of `pieceSize`. */
export function streamOf(
  bytes: Uint8Array,
  pieceSize = 64 * 1024,
): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.slice(offset, offset + pieceSize));
      offset += pieceSize;
    },
  });
}

export async function readAll(
  stream: ReadableStream<Uint8Array>,
): Promise<Uint8Array> {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let offset = 0; offset < length; offset += 65536) {
    crypto.getRandomValues(
      out.subarray(offset, Math.min(offset + 65536, length)),
    );
  }
  return out;
}

const toolDir = fileURLToPath(new URL("../../../.tools/age/", import.meta.url));

/** Runs a tool from the pinned age release. Fails, never skips, when it is missing. */
export function age(
  tool: "age" | "age-keygen",
  args: string[],
  input?: Uint8Array | string,
) {
  const path = `${toolDir}${tool}`;
  if (!existsSync(path))
    throw new Error(`${path} is missing: run node scripts/fetch-age.ts`);
  return spawnSync(path, args, { input, maxBuffer: 1 << 30 });
}
