// The Docker image's storage steps (docs/SELF-HOSTING.md), called by selfhost/start.ts:
//   secrets     Garage's cluster secret and admin token, made once in /data/keys
//   setUpGarage a one-node layout, the app's key and bucket, and the bucket's rules; on every start, each
//               step skipped when already done
//   setRules    the bucket's rules: the app's CORS rule and the lifecycle rules (packages/server/src/setup.ts)
// Run on its own, `node selfhost/setup.ts bucket` gives a bucket elsewhere its rules, with the S3_* settings
// and APP_ORIGIN, when its keys may change them. Nothing secret is printed.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  corsConfiguration,
  lifecycleConfiguration,
  putBucketCors,
  putBucketLifecycle,
} from "../packages/server/src/setup.ts";
import type { S3Config } from "../packages/server/src/storage.ts";

const KEYS = "/data/keys";
export const GARAGE_S3 = "http://127.0.0.1:3900";
const GARAGE_ADMIN = "http://127.0.0.1:3903";
export const GARAGE_REGION = "garage";
export const BUCKET = "almondtransfer";
/** Garage weighs nodes by capacity to share data between them; with one node it limits nothing. */
const CAPACITY = 10 ** 12;
const SETUP_KEY = "setup";

const keyFile = (name: string) => `${KEYS}/${name}`;
const readKey = (name: string) => readFileSync(keyFile(name), "utf8").trim();
/** Writes a key file readable by its owner only; never replaces one. */
function writeKey(name: string, value: string): void {
  if (!existsSync(keyFile(name)))
    writeFileSync(keyFile(name), `${value}\n`, { mode: 0o600, flag: "wx" });
}
const random = (bytes: number) =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(bytes)));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function secrets(): void {
  mkdirSync(KEYS, { recursive: true, mode: 0o700 });
  writeKey("garage_rpc_secret", random(32).toString("hex"));
  writeKey("garage_admin_token", random(32).toString("base64"));
}

export async function setRules(
  config: S3Config,
  appOrigin: string,
): Promise<void> {
  await putBucketCors(config, corsConfiguration([appOrigin]));
  await putBucketLifecycle(config, lifecycleConfiguration());
}

/** Calls Garage's admin API (v2). With `missing`, `undefined` when it answers 404. */
async function admin(
  operation: string,
  body?: unknown,
  missing = false,
): Promise<unknown> {
  const response = await fetch(`${GARAGE_ADMIN}/v2/${operation}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      authorization: `Bearer ${readKey("garage_admin_token")}`,
      ...(body !== undefined && { "content-type": "application/json" }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (missing && response.status === 404) return undefined;
  if (!response.ok)
    throw new Error(
      `garage ${operation.split("?")[0] ?? ""}: status ${String(response.status)}`,
    );
  return JSON.parse(text) as unknown;
}

interface Key {
  accessKeyId: string;
  secretAccessKey: string;
}

/** Sets Garage up for the app at `appOrigin`. Returns the app's key, which can read and write only. */
export async function setUpGarage(appOrigin: string): Promise<Key> {
  let status: { nodes: { id: string; role: unknown }[] } | undefined;
  for (let attempt = 0; status === undefined; attempt++) {
    try {
      status = (await admin("GetClusterStatus")) as typeof status;
    } catch (error) {
      if (attempt === 120) throw error;
      await sleep(500);
    }
  }
  const [node, ...others] = status.nodes;
  if (!node || others.length > 0)
    throw new Error("garage: expected a single node");
  if (node.role === null || node.role === undefined) {
    const { version } = (await admin("GetClusterLayout")) as {
      version: number;
    };
    await admin("UpdateClusterLayout", {
      roles: [{ id: node.id, zone: "dc1", capacity: CAPACITY, tags: [] }],
    });
    await admin("ApplyClusterLayout", { version: version + 1 });
    console.log("storage: layout applied");
  }
  for (let attempt = 0; ; attempt++) {
    const health = await fetch(`${GARAGE_ADMIN}/health`);
    await health.body?.cancel();
    if (health.ok) break;
    if (attempt === 120) throw new Error("garage: not healthy");
    await sleep(500);
  }

  // The app's key: written once, the id last, so a key id without its secret never exists.
  if (!existsSync(keyFile("s3_access_key_id"))) {
    const key = (await admin("CreateKey", { name: "app" })) as Key;
    writeKey("s3_secret_access_key", key.secretAccessKey);
    writeKey("s3_access_key_id", key.accessKeyId);
    console.log("storage: key made");
  }
  const app: Key = {
    accessKeyId: readKey("s3_access_key_id"),
    secretAccessKey: readKey("s3_secret_access_key"),
  };
  let bucket = (await admin(
    `GetBucketInfo?globalAlias=${BUCKET}`,
    undefined,
    true,
  )) as { id: string } | undefined;
  if (bucket === undefined) {
    bucket = (await admin("CreateBucket", { globalAlias: BUCKET })) as {
      id: string;
    };
    console.log("storage: bucket made");
  }
  await admin("AllowBucketKey", {
    bucketId: bucket.id,
    accessKeyId: app.accessKeyId,
    permissions: { read: true, write: true },
  });

  // The rules, with a key made for them and deleted after: the app's own key cannot change its bucket.
  // A start stopped half way may have left one behind.
  const listed = (await admin("ListKeys")) as { id: string; name: string }[];
  for (const key of listed.filter((key) => key.name === SETUP_KEY))
    await admin(`DeleteKey?id=${encodeURIComponent(key.id)}`, {});
  const owner = (await admin("CreateKey", { name: SETUP_KEY })) as Key;
  try {
    await admin("AllowBucketKey", {
      bucketId: bucket.id,
      accessKeyId: owner.accessKeyId,
      permissions: { owner: true },
    });
    await setRules(
      {
        endpoint: GARAGE_S3,
        region: GARAGE_REGION,
        bucket: BUCKET,
        accessKeyId: owner.accessKeyId,
        secretAccessKey: owner.secretAccessKey,
      },
      appOrigin,
    );
  } finally {
    await admin(`DeleteKey?id=${encodeURIComponent(owner.accessKeyId)}`, {});
  }
  return app;
}

const setting = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};
const bucketElsewhere = (): S3Config => ({
  endpoint: setting("S3_ENDPOINT"),
  region: process.env["S3_REGION"] ?? "auto",
  bucket: setting("S3_BUCKET"),
  accessKeyId: setting("S3_ACCESS_KEY_ID"),
  secretAccessKey: setting("S3_SECRET_ACCESS_KEY"),
});

/** The bucket this instance uses, with the app's own key: the one set, or Garage's. */
export const bucketConfig = (): S3Config =>
  process.env["S3_ENDPOINT"]
    ? bucketElsewhere()
    : {
        endpoint: GARAGE_S3,
        region: GARAGE_REGION,
        bucket: BUCKET,
        accessKeyId: readKey("s3_access_key_id"),
        secretAccessKey: readKey("s3_secret_access_key"),
      };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv[2] !== "bucket")
      throw new Error("usage: node selfhost/setup.ts bucket");
    const appOrigin = new URL(setting("APP_ORIGIN")).origin;
    await setRules(bucketElsewhere(), appOrigin);
    console.log(`bucket: rules set for ${appOrigin}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "setup failed");
    process.exit(1);
  }
}
