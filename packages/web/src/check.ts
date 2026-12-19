// The bot check's page (DECISIONS D43, D54), served from an origin of its own and shown only inside the
// app's frame (its policy's frame-ancestors). Cloudflare's Turnstile script runs here, never on the
// app's origin, which keeps the inbox keys (L5). Each token goes to the app's origin alone, and only the
// frame's parent at that origin is listened to.
declare const APP_ORIGIN: string;
declare const SITE_KEY: string;

interface Turnstile {
  render(container: string, options: Record<string, unknown>): string;
  reset(widget: string): void;
}
interface CheckWindow {
  onTurnstile?: () => void;
  turnstile?: Turnstile;
}

const tell = (kind: string, token?: string) => {
  parent.postMessage(
    token === undefined ? { kind } : { kind, token },
    APP_ORIGIN,
  );
};
const own = window as unknown as CheckWindow;
let widget: string | undefined;

own.onTurnstile = () => {
  const turnstile = own.turnstile;
  if (!turnstile) {
    tell("error");
    return;
  }
  // Shown only when Cloudflare wants a click; a used or expired token is replaced (the options are on
  // developers.cloudflare.com/turnstile/get-started/client-side-rendering/widget-configurations).
  widget = turnstile.render("#check", {
    sitekey: SITE_KEY,
    appearance: "interaction-only",
    theme: "light",
    size: "normal",
    "response-field": false,
    "refresh-expired": "auto",
    callback: (token: string) => {
      tell("token", token);
    },
    "expired-callback": () => {
      tell("expired");
    },
    "error-callback": () => {
      tell("error");
    },
    "unsupported-callback": () => {
      tell("error");
    },
    "timeout-callback": () => {
      tell("expired");
    },
    "before-interactive-callback": () => {
      tell("show");
    },
    "after-interactive-callback": () => {
      tell("hide");
    },
  });
  tell("ready");
};

addEventListener("message", (event) => {
  if (event.source !== parent || event.origin !== APP_ORIGIN) return;
  if (event.data === "reset" && widget !== undefined)
    own.turnstile?.reset(widget);
});
