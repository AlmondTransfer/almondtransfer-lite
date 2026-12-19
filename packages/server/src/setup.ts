// Bucket settings the app needs, applied through the S3 API (Node only). The CORS rule lets the app's
// pages upload parts and read each part's ETag, and read ranges of a download (ARCHITECTURE.md, "Upload
// path"). The lifecycle rules are a backstop for the sweep (sweep.ts), which deletes within minutes. The
// hosted bucket gets its CORS rule from Terraform.
import { createHash } from "node:crypto";
import { AwsClient } from "aws4fetch";
import type { S3Config } from "./storage.ts";
import { escapeXml, xmlValues } from "./xml.ts";

/** The CORS configuration for the app's origins, as S3's PutBucketCors takes it. */
export function corsConfiguration(origins: readonly string[]): string {
  const tag = (name: string, value: string) =>
    `<${name}>${escapeXml(value)}</${name}>`;
  return [
    "<CORSConfiguration><CORSRule>",
    ...origins.map((origin) => tag("AllowedOrigin", origin)),
    ...["PUT", "GET", "HEAD"].map((method) => tag("AllowedMethod", method)),
    // Current browsers send a single range without asking; this answers any that ask first.
    tag("AllowedHeader", "range"),
    // Content-Length and Content-Type are readable without being listed.
    tag("ExposeHeader", "ETag"),
    tag("ExposeHeader", "Content-Range"),
    tag("MaxAgeSeconds", "3600"),
    "</CORSRule></CORSConfiguration>",
  ].join("");
}

/** Days after which the bucket deletes a file itself, if the sweep has not: past the longest link. */
export const FILE_DAYS = 7;
/** Days after which the bucket drops an upload that was started and never finished. */
export const UPLOAD_DAYS = 1;

/** The lifecycle rules, as S3's PutBucketLifecycleConfiguration takes them. Every file is under files/. */
export function lifecycleConfiguration(): string {
  const rule = (id: string, action: string) =>
    `<Rule><ID>${id}</ID><Status>Enabled</Status><Filter><Prefix>files/</Prefix></Filter>${action}</Rule>`;
  return [
    "<LifecycleConfiguration>",
    rule("files", `<Expiration><Days>${String(FILE_DAYS)}</Days></Expiration>`),
    rule(
      "uploads",
      `<AbortIncompleteMultipartUpload><DaysAfterInitiation>${String(UPLOAD_DAYS)}</DaysAfterInitiation></AbortIncompleteMultipartUpload>`,
    ),
    "</LifecycleConfiguration>",
  ].join("");
}

export function putBucketCors(
  config: S3Config,
  configuration: string,
): Promise<void> {
  return putBucketSetting(config, "cors", configuration);
}

export function putBucketLifecycle(
  config: S3Config,
  configuration: string,
): Promise<void> {
  return putBucketSetting(config, "lifecycle", configuration);
}

async function putBucketSetting(
  config: S3Config,
  setting: "cors" | "lifecycle",
  configuration: string,
): Promise<void> {
  const client = new AwsClient({
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    service: "s3",
    region: config.region,
    retries: 0,
  });
  const url = `${config.endpoint.replace(/\/+$/, "")}/${config.bucket}?${setting}`;
  const response = await client.fetch(url, {
    method: "PUT",
    body: configuration,
    // S3 requires Content-MD5 on this call.
    headers: {
      "content-md5": createHash("md5").update(configuration).digest("base64"),
    },
  });
  const text = await response.text();
  if (!response.ok)
    throw new Error(
      `put bucket ${setting}: status ${String(response.status)}: ${text.slice(0, 200)}`,
    );
}

/**
 * How many buckets other than `config.bucket` the keys can see, after checking that they can read
 * `config.bucket`. The keys a Worker presigns with should reach its own bucket only: on R2, keys made from
 * an API token that may manage the account's buckets also sign requests for every bucket in it, and can
 * list them all. Keys that cannot list buckets at all see none.
 */
export async function otherBuckets(config: S3Config): Promise<number> {
  const client = new AwsClient({
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    service: "s3",
    region: config.region,
  });
  const endpoint = config.endpoint.replace(/\/+$/, "");
  const own = await client.fetch(
    `${endpoint}/${config.bucket}?list-type=2&max-keys=1`,
  );
  await own.body?.cancel();
  if (own.status !== 200)
    throw new Error(
      `the keys cannot read ${config.bucket}: status ${String(own.status)}`,
    );
  const all = await client.fetch(`${endpoint}/`);
  const text = await all.text();
  if (all.status !== 200) return 0;
  return xmlValues(text, "Name").filter((name) => name !== config.bucket)
    .length;
}
