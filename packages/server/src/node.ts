// The app on Node, for self-hosting and the browser tests: the API under /api/ and the built pages from
// one directory, on one origin. The API code is the same as on Workers (api.ts). With the bot check
// (D54), its page is served to requests for its own host, and nothing else is served there.
import { createReadStream, readFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { handle, type Deps } from "./api.ts";
import { isLinkPage, isPage, pageFile } from "./pages.ts";
import { UNKNOWN_VISITOR } from "./rate.ts";

const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml",
  ".webmanifest": "application/manifest+json",
};

// The same headers as packages/web/_headers, which Workers static assets apply.
const pageHeaders = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  // The pages' CSP is in their <meta> tag; frame-ancestors only works as a header.
  "content-security-policy": "frame-ancestors 'none'",
  "cross-origin-opener-policy": "same-origin",
  "permissions-policy":
    "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  "strict-transport-security": "max-age=31536000",
};

/** The path asked for, or undefined if the request does not name one: any text can come here, and `//`
 * is not an address on its own, so a path is only ever read after an origin. */
export function pathOf(message: IncomingMessage): string | undefined {
  const url = message.url ?? "";
  return url.startsWith("/")
    ? new URL(`http://localhost${url}`).pathname
    : undefined;
}

function toRequest(message: IncomingMessage): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(message.headers)) {
    if (value === undefined) continue;
    headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  const method = message.method ?? "GET";
  const init: RequestInit & { duplex?: "half" } = { method, headers };
  if (method !== "GET" && method !== "HEAD") {
    init.body = Readable.toWeb(message) as ReadableStream<Uint8Array>;
    init.duplex = "half";
  }
  return new Request(`http://localhost${message.url ?? ""}`, init);
}

async function send(response: Response, out: ServerResponse): Promise<void> {
  out.writeHead(response.status, Object.fromEntries(response.headers));
  out.end(Buffer.from(await response.arrayBuffer()));
}

/** A file under `root` for this path, or undefined. Never anything outside `root`. */
async function staticFile(
  root: string,
  pathname: string,
): Promise<string | undefined> {
  let path: string;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    return undefined;
  }
  if (path.endsWith("/")) path += "index.html";
  const file = resolve(root, `.${path}`);
  if (!file.startsWith(root + sep)) return undefined;
  if (file === join(root, "_headers")) return undefined; // settings for Workers, not a page
  try {
    return (await stat(file)).isFile() ? file : undefined;
  } catch {
    return undefined;
  }
}

/** The headers a built check page's _headers file gives every path (packages/web/build.ts). */
function headersFile(path: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const header = /^\s+([A-Za-z-]+):\s*(.+)$/.exec(line);
    if (header?.[1] && header[2])
      headers[header[1].toLowerCase()] = header[2].trim();
  }
  return headers;
}

/** Where the bot check's page is served: requests whose Host header is `host` get `dir`'s page. */
export interface CheckPage {
  host: string;
  dir: string;
}

function checkServer(check: CheckPage) {
  const page = readFileSync(join(check.dir, "index.html"));
  const headers = headersFile(join(check.dir, "_headers"));
  return (pathname: string, message: IncomingMessage, out: ServerResponse) => {
    const method = message.method ?? "GET";
    if (pathname !== "/" || (method !== "GET" && method !== "HEAD")) {
      out.writeHead(404, { ...headers, "content-type": types[".txt"] });
      out.end("Not found\n");
      return;
    }
    out.writeHead(200, {
      ...headers,
      "content-type": types[".html"],
      "content-length": String(page.length),
    });
    out.end(method === "HEAD" ? undefined : page);
  };
}

/** A request handler for node:http. `staticDir` holds the built app; without it only the API answers.
 * `trustProxy`: take the visitor's address from X-Forwarded-For's last entry, the one the proxy in front
 * wrote, instead of the connection's (rate.ts). A proxy may keep what it was sent and add to it, so
 * anyone can write the entries before it. */
export function nodeHandler(
  deps: Deps,
  staticDir?: string,
  trustProxy = false,
  check?: CheckPage,
) {
  const checkPage = check && {
    host: check.host,
    serve: checkServer(check),
  };
  const visitorOf = (message: IncomingMessage): string => {
    const forwarded = message.headers["x-forwarded-for"];
    const last = (Array.isArray(forwarded) ? forwarded.join(",") : forwarded)
      ?.split(",")
      .at(-1)
      ?.trim();
    return (
      (trustProxy && last ? last : message.socket.remoteAddress) ??
      UNKNOWN_VISITOR
    );
  };
  const root = staticDir === undefined ? undefined : resolve(staticDir);
  const serve = async (
    pathname: string,
    message: IncomingMessage,
    out: ServerResponse,
  ) => {
    try {
      if (pathname.startsWith("/api/")) {
        await send(
          await handle(toRequest(message), deps, visitorOf(message)),
          out,
        );
        return;
      }
      const method = message.method ?? "GET";
      if (method !== "GET" && method !== "HEAD") {
        out.writeHead(405, { ...pageHeaders, allow: "GET, HEAD" }).end();
        return;
      }
      const file =
        root &&
        ((await staticFile(root, pathname)) ??
          (isPage(pathname)
            ? ((await staticFile(root, `${pageFile(pathname)}.html`)) ??
              (await staticFile(root, "/app.html")))
            : undefined));
      if (!file) {
        out.writeHead(404, { ...pageHeaders, "content-type": types[".txt"] });
        out.end("Not found\n");
        return;
      }
      const { size, mtimeMs } = await stat(file);
      // As Workers serves them (packages/web/_headers): asked for again with an ETag, so an unchanged
      // file answers 304.
      const etag = `"${String(size)}-${String(Math.trunc(mtimeMs))}"`;
      const headers = {
        ...pageHeaders,
        ...(isLinkPage(pathname) && { "x-robots-tag": "noindex" }),
        etag,
        "cache-control":
          extname(file) === ".html" ? "no-cache, no-transform" : "no-cache",
      };
      if (message.headers["if-none-match"] === etag) {
        out.writeHead(304, headers).end();
        return;
      }
      out.writeHead(200, {
        ...headers,
        "content-type": types[extname(file)] ?? "application/octet-stream",
        "content-length": String(size),
      });
      if (method === "HEAD") out.end();
      else await pipeline(createReadStream(file), out);
    } catch (error) {
      deps.onError?.(error);
      if (out.headersSent) out.destroy();
      else out.writeHead(500).end();
    }
  };
  return (message: IncomingMessage, out: ServerResponse): void => {
    const pathname = pathOf(message);
    if (pathname === undefined) {
      out.writeHead(400, { ...pageHeaders, connection: "close" }).end();
      return;
    }
    if (checkPage && message.headers.host?.toLowerCase() === checkPage.host) {
      checkPage.serve(pathname, message, out);
      return;
    }
    void serve(pathname, message, out);
  };
}
