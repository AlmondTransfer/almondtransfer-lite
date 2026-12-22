// The storage interface: an S3-compatible bucket, through the S3 API only (CLAUDE.md §6), so R2, AWS S3,
// Garage and others all work. Requests are signed with aws4fetch (AWS Signature Version 4).
import { AwsClient, AwsV4Signer } from "aws4fetch";
import { escapeXml, xmlValues } from "./xml.ts";

export interface Storage {
  /** Starts a multipart upload and returns its upload id. */
  startUpload(key: string): Promise<string>;
  /** A URL that accepts one part of exactly `size` bytes, for `seconds`. */
  partUrl(
    key: string,
    uploadId: string,
    part: number,
    size: number,
    seconds: number,
  ): Promise<string>;
  /** Joins the parts, given each part's ETag in order. False if the bucket refuses them. */
  finishUpload(
    key: string,
    uploadId: string,
    etags: readonly string[],
  ): Promise<boolean>;
  abortUpload(key: string, uploadId: string): Promise<void>;
  /** The object's size in bytes, or undefined if there is none. */
  size(key: string): Promise<number | undefined>;
  /** A URL that reads the object, for `seconds`. */
  downloadUrl(key: string, seconds: number): Promise<string>;
  remove(key: string): Promise<void>;
  /** Copies an object of `size` bytes inside the bucket, in parts of `partSize` (at least 5 MiB). */
  copy(
    from: string,
    to: string,
    size: number,
    partSize?: number,
  ): Promise<void>;
  /** Every key that starts with `prefix`. */
  list(prefix: string): Promise<string[]>;
}

export interface S3Config {
  /** The S3 endpoint, such as https://<account-id>.r2.cloudflarestorage.com. Requests are path-style. */
  readonly endpoint: string;
  /**
   * Where browsers reach the bucket, when not at `endpoint`: a proxy in front of it that passes the Host
   * header on, as in the Docker setup (docs/SELF-HOSTING.md). Part and download URLs are signed for it;
   * the server's own calls still go to `endpoint`.
   */
  readonly publicEndpoint?: string;
  /** "auto" for R2. */
  readonly region: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
}

/** One copied part. S3 copies at most 5 GiB in one go, and a file's encrypted body can be a little over. */
const COPY_PART = 1024 ** 3;

export class StorageError extends Error {
  override name = "StorageError";
}

async function expect(
  response: Response,
  what: string,
  allowed: readonly number[] = [],
): Promise<string> {
  const text = await response.text();
  if (!response.ok && !allowed.includes(response.status))
    throw new StorageError(`${what}: status ${String(response.status)}`);
  return text;
}

export function s3Storage(config: S3Config): Storage {
  const credentials = {
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    service: "s3",
    region: config.region,
  };
  const client = new AwsClient({ ...credentials, retries: 2 });
  const at = (endpoint: string) =>
    `${endpoint.replace(/\/+$/, "")}/${config.bucket}`;
  const base = at(config.endpoint);
  const publicBase = at(config.publicEndpoint ?? config.endpoint);

  function objectUrl(
    key: string,
    query: Record<string, string> = {},
    from = base,
  ): string {
    const url = new URL(`${from}/${key}`);
    for (const [name, value] of Object.entries(query))
      url.searchParams.set(name, value);
    return url.toString();
  }

  async function presign(
    method: string,
    url: string,
    seconds: number,
    headers: Record<string, string> = {},
  ): Promise<string> {
    const target = new URL(url);
    target.searchParams.set("X-Amz-Expires", String(seconds));
    // allHeaders: sign Content-Length too, so the bucket refuses a part of any other size.
    const signer = new AwsV4Signer({
      ...credentials,
      url: target.toString(),
      method,
      headers,
      signQuery: true,
      allHeaders: true,
    });
    return (await signer.sign()).url.toString();
  }

  const storage: Storage = {
    async startUpload(key) {
      const response = await client.fetch(`${base}/${key}?uploads`, {
        method: "POST",
      });
      const [uploadId] = xmlValues(
        await expect(response, "start upload"),
        "UploadId",
      );
      if (!uploadId) throw new StorageError("start upload: no upload id");
      return uploadId;
    },

    partUrl(key, uploadId, part, size, seconds) {
      const url = objectUrl(
        key,
        { partNumber: String(part), uploadId },
        publicBase,
      );
      return presign("PUT", url, seconds, { "content-length": String(size) });
    },

    async finishUpload(key, uploadId, etags) {
      const parts = etags
        .map(
          (etag, index) =>
            `<Part><PartNumber>${String(index + 1)}</PartNumber><ETag>${escapeXml(etag)}</ETag></Part>`,
        )
        .join("");
      const response = await client.fetch(objectUrl(key, { uploadId }), {
        method: "POST",
        body: `<CompleteMultipartUpload>${parts}</CompleteMultipartUpload>`,
      });
      const text = await response.text();
      if (response.status >= 500)
        throw new StorageError(
          `finish upload: status ${String(response.status)}`,
        );
      // S3 may answer 200 and still report an error in the body.
      return response.ok && !text.includes("<Error>");
    },

    async abortUpload(key, uploadId) {
      const response = await client.fetch(objectUrl(key, { uploadId }), {
        method: "DELETE",
      });
      await expect(response, "abort upload", [404]);
    },

    async size(key) {
      const response = await client.fetch(objectUrl(key), { method: "HEAD" });
      await expect(response, "size", [404]);
      if (response.status === 404) return undefined;
      const length = Number(response.headers.get("content-length"));
      if (!Number.isSafeInteger(length) || length < 0)
        throw new StorageError("size: no length");
      return length;
    },

    downloadUrl(key, seconds) {
      return presign("GET", objectUrl(key, {}, publicBase), seconds);
    },

    async remove(key) {
      const response = await client.fetch(objectUrl(key), {
        method: "DELETE",
      });
      await expect(response, "remove", [404]);
    },

    async copy(from, to, size, partSize = COPY_PART) {
      const uploadId = await storage.startUpload(to);
      try {
        const etags: string[] = [];
        for (let start = 0; start < size; start += partSize) {
          const end = Math.min(start + partSize, size) - 1;
          const partNumber = String(etags.length + 1);
          const response = await client.fetch(
            objectUrl(to, { partNumber, uploadId }),
            {
              method: "PUT",
              headers: {
                "x-amz-copy-source": `/${config.bucket}/${from}`,
                "x-amz-copy-source-range": `bytes=${String(start)}-${String(end)}`,
              },
            },
          );
          // S3 may answer 200 and still report an error in the body, which then has no ETag.
          const [etag] = xmlValues(await expect(response, "copy"), "ETag");
          if (!etag) throw new StorageError("copy: no ETag");
          etags.push(etag);
        }
        if (!(await storage.finishUpload(to, uploadId, etags)))
          throw new StorageError("copy: the parts did not join");
      } catch (error) {
        await storage.abortUpload(to, uploadId);
        throw error;
      }
    },

    async list(prefix) {
      const keys: string[] = [];
      let token: string | undefined;
      do {
        const query: Record<string, string> = { "list-type": "2", prefix };
        if (token !== undefined) query["continuation-token"] = token;
        const url = new URL(base);
        for (const [name, value] of Object.entries(query))
          url.searchParams.set(name, value);
        const text = await expect(await client.fetch(url.toString()), "list");
        keys.push(...xmlValues(text, "Key"));
        token =
          xmlValues(text, "IsTruncated")[0] === "true"
            ? xmlValues(text, "NextContinuationToken")[0]
            : undefined;
      } while (token !== undefined);
      return keys;
    },
  };
  return storage;
}
