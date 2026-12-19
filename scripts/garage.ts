// A throwaway Garage server, an S3-compatible store, in Docker for the storage, API and browser tests.
// Each run makes a fresh container, cluster secret, buckets and key, and removes the container
// afterwards. Nothing here is a real secret. MinIO no longer publishes container images, so it is not
// used (DECISIONS D27).
//
// Two buckets: S3_BUCKET has the app's CORS rule for the given origins; S3_BUCKET_NO_ETAG has the same
// rule without exposing ETag, so the browser tests can show what a browser cannot read without it.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  corsConfiguration,
  putBucketCors,
} from "../packages/server/src/setup.ts";

const IMAGE =
  "dxflrs/garage:v2.6.0@sha256:4b5a318fc9fe2fbec5d3af590eeafe05d83492e6411266fa0b9e215c20264013";
const BUCKET = "almond-test";
const BUCKET_NO_ETAG = "almond-test-no-etag";
const REGION = "garage";

export interface Garage {
  /** The S3_* variables the tests read. */
  env: Record<string, string>;
  stop(): void;
}

function docker(args: string[]): string {
  const result = spawnSync("docker", args, { encoding: "utf8" });
  if (result.error)
    throw new Error(
      `docker is needed for the storage tests: ${result.error.message}`,
    );
  if (result.status !== 0)
    throw new Error(`docker ${args[0] ?? ""} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

const hex = (bytes: number) =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("hex");

/** `origins`: the browser origins the buckets' CORS rules allow. */
export async function startGarage(
  origins: readonly string[] = [],
): Promise<Garage> {
  const name = `almond-test-garage-${String(process.pid)}`;
  const config = [
    `metadata_dir = "/var/lib/garage/meta"`,
    `data_dir = "/var/lib/garage/data"`,
    `db_engine = "sqlite"`,
    `replication_factor = 1`,
    `rpc_bind_addr = "[::]:3901"`,
    `rpc_public_addr = "127.0.0.1:3901"`,
    `[s3_api]`,
    `s3_region = "${REGION}"`,
    `api_bind_addr = "[::]:3900"`,
    ``,
  ].join("\n");
  const dir = mkdtempSync(join(tmpdir(), "almond-garage-"));
  try {
    writeFileSync(join(dir, "garage.toml"), config);
    docker([
      "create",
      "--name",
      name,
      "--env",
      `GARAGE_RPC_SECRET=${hex(32)}`,
      "--publish",
      "127.0.0.1::3900",
      IMAGE,
    ]);
    docker(["cp", join(dir, "garage.toml"), `${name}:/etc/garage.toml`]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const stop = () => {
    spawnSync("docker", ["rm", "--force", name], { stdio: "ignore" });
  };
  try {
    docker(["start", name]);
    const garage = (...args: string[]) =>
      docker(["exec", name, "/garage", ...args]);
    let node = "";
    for (let attempt = 0; node === ""; attempt++) {
      try {
        node = garage("node", "id", "--quiet").split("@")[0] ?? "";
      } catch (error) {
        if (attempt === 60) throw error;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
    garage("layout", "assign", "--zone", "dc1", "--capacity", "1G", node);
    garage("layout", "apply", "--version", "1");
    const keyId = `GK${hex(12)}`;
    const secret = hex(32);
    garage("key", "import", "--yes", "-n", "test", keyId, secret);
    for (const bucket of [BUCKET, BUCKET_NO_ETAG]) {
      garage("bucket", "create", bucket);
      garage(
        "bucket",
        "allow",
        "--read",
        "--write",
        "--owner",
        bucket,
        "--key",
        "test",
      );
    }
    // A second key, for the main bucket only: the keys a Worker should have.
    const oneBucketKeyId = `GK${hex(12)}`;
    const oneBucketSecret = hex(32);
    garage(
      "key",
      "import",
      "--yes",
      "-n",
      "one-bucket",
      oneBucketKeyId,
      oneBucketSecret,
    );
    garage(
      "bucket",
      "allow",
      "--read",
      "--write",
      BUCKET,
      "--key",
      "one-bucket",
    );
    const address = docker(["port", name, "3900/tcp"]).split("\n")[0] ?? "";
    const env = {
      S3_ENDPOINT: `http://${address}`,
      S3_REGION: REGION,
      S3_BUCKET: BUCKET,
      S3_BUCKET_NO_ETAG: BUCKET_NO_ETAG,
      S3_ACCESS_KEY_ID: keyId,
      S3_SECRET_ACCESS_KEY: secret,
      S3_ONE_BUCKET_ACCESS_KEY_ID: oneBucketKeyId,
      S3_ONE_BUCKET_SECRET_ACCESS_KEY: oneBucketSecret,
    };
    if (origins.length > 0) {
      const config = {
        endpoint: env.S3_ENDPOINT,
        region: REGION,
        accessKeyId: keyId,
        secretAccessKey: secret,
      };
      const cors = corsConfiguration(origins);
      const withoutEtag = cors.replace("<ExposeHeader>ETag</ExposeHeader>", "");
      if (withoutEtag === cors)
        throw new Error("garage: the CORS rule has no ETag");
      await putBucketCors({ ...config, bucket: BUCKET }, cors);
      await putBucketCors({ ...config, bucket: BUCKET_NO_ETAG }, withoutEtag);
    }
    return { env, stop };
  } catch (error) {
    stop();
    throw error;
  }
}
