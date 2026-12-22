// The app on Cloudflare Workers: the API under /api/, with D1 for metadata and R2 through its S3 API.
// The built pages are Workers static assets, served without running this code (wrangler.jsonc), except
// the app's own pages, which this code answers from their own files or app.html (pages.ts). The headers
// are in packages/web/_headers, by the address asked of the assets. Settings come from the Worker's variables and secrets:
//   S3_ENDPOINT, S3_REGION, S3_BUCKET (variables); S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY (secrets);
//   optionally ALERTS, an email-sending binding, with ALERT_FROM and ALERT_TO (variables), for the
//   safeguards' alerts (safeguards.ts). Without them, alerts are logged. Optionally MAIL, another such
//   binding, which may write to anyone, with MAIL_FROM and APP_ORIGIN (variables), for the emails owners
//   ask for (notices.ts): without them, none are offered. RATE_API, RATE_ASK, RATE_FILE
//   and RATE_REPORT are Cloudflare's rate-limiting bindings for the per-visitor limits (rate.ts), keyed
//   by the address Cloudflare gives in CF-Connecting-IP. Optionally the bot check (human.ts, D54):
//   TURNSTILE_SECRET (a secret) and TURNSTILE_HOSTNAME (a variable, the check page's hostname), both or
//   neither.
// A cron trigger runs the sweep every minute (sweep.ts). It logs only an error's name and message, and
// how many files the sweep removed: never a body.
import { handle, type Deps } from "./api.ts";
import { d1Sql, type D1Database } from "./d1.ts";
import { humanCheck } from "./human.ts";
import { isLinkPage, isPage, pageFile } from "./pages.ts";
import { appOrigin, type Mail } from "./mail.ts";
import { planWith } from "./plan.ts";
import { s3Storage } from "./storage.ts";
import { UNKNOWN_VISITOR, type Limiter, type RateKind } from "./rate.ts";
import { sweep } from "./sweep.ts";

/** Files the sweep removes in one run: at most two subrequests each, within the free plan's 50. */
const SWEEP_BATCH = 15;

export interface Env {
  DB: D1Database;
  ASSETS: { fetch(request: Request): Promise<Response> };
  S3_ENDPOINT: string;
  S3_REGION: string;
  S3_BUCKET: string;
  S3_ACCESS_KEY_ID: string;
  S3_SECRET_ACCESS_KEY: string;
  ALERTS?: {
    send(message: {
      from: string;
      to: string;
      subject: string;
      text: string;
    }): Promise<unknown>;
  };
  ALERT_FROM?: string;
  ALERT_TO?: string;
  MAIL?: {
    send(message: {
      from: { email: string; name: string };
      to: string;
      subject: string;
      text: string;
      html: string;
    }): Promise<unknown>;
  };
  MAIL_FROM?: string;
  APP_ORIGIN?: string;
  PLAN?: string;
  RATE_API: RateBinding;
  RATE_ASK: RateBinding;
  RATE_FILE: RateBinding;
  RATE_REPORT: RateBinding;
  TURNSTILE_SECRET?: string;
  TURNSTILE_HOSTNAME?: string;
}

interface RateBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

function bindingLimiter(env: Env): Limiter {
  const bindings: Record<RateKind, RateBinding> = {
    api: env.RATE_API,
    ask: env.RATE_ASK,
    file: env.RATE_FILE,
    report: env.RATE_REPORT,
  };
  return {
    allow: async (kind, visitor) =>
      (await bindings[kind].limit({ key: visitor })).success,
  };
}

const report = (error: unknown) => {
  console.error(
    error instanceof Error ? `${error.name}: ${error.message}` : "error",
  );
};

function mailOf({ MAIL, MAIL_FROM, APP_ORIGIN }: Env): Mail | undefined {
  if (!MAIL || !MAIL_FROM || !APP_ORIGIN) return undefined;
  return {
    origin: appOrigin(APP_ORIGIN),
    send: (message) =>
      MAIL.send({
        from: { email: MAIL_FROM, name: "Almond Transfer Lite" },
        ...message,
      }).then(
        () => undefined,
        (error: unknown) => {
          // Cloudflare's code only: its message may name the address.
          const code =
            error instanceof Error && "code" in error ? String(error.code) : "";
          throw new Error(`mail: ${code || "not sent"}`);
        },
      ),
  };
}

function deps(env: Env): Deps {
  const human = humanCheck(env.TURNSTILE_SECRET, env.TURNSTILE_HOSTNAME);
  const mail = mailOf(env);
  return {
    ...(human && { human }),
    ...(mail && { mail }),
    db: d1Sql(env.DB),
    storage: s3Storage({
      endpoint: env.S3_ENDPOINT,
      region: env.S3_REGION,
      bucket: env.S3_BUCKET,
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    }),
    plan: planWith(env.PLAN),
    now: Date.now,
    onError: report,
    limiter: bindingLimiter(env),
    alert: async (subject, text) => {
      if (env.ALERTS && env.ALERT_FROM && env.ALERT_TO)
        await env.ALERTS.send({
          from: env.ALERT_FROM,
          to: env.ALERT_TO,
          subject,
          text,
        });
      else console.log(`alert: ${subject}`);
    },
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (isPage(url.pathname)) {
      const asset = (path: string) =>
        env.ASSETS.fetch(new Request(new URL(path, url), request));
      let page = await asset(pageFile(url.pathname));
      if (page.status === 404) {
        await page.body?.cancel();
        page = await asset("/app");
      }
      if (!isLinkPage(url.pathname)) return page;
      const marked = new Response(page.body, page);
      marked.headers.set("X-Robots-Tag", "noindex");
      return marked;
    }
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    return handle(
      request,
      deps(env),
      request.headers.get("CF-Connecting-IP") ?? UNKNOWN_VISITOR,
    );
  },

  async scheduled(_controller: unknown, env: Env): Promise<void> {
    const { removed, failed } = await sweep(deps(env), SWEEP_BATCH);
    if (removed + failed > 0)
      console.log(
        `sweep: removed ${String(removed)}, failed ${String(failed)}`,
      );
  },
};
