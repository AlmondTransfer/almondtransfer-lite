// Draws the icons and the link-preview image from packages/web/favicon.svg and the brand's own fonts
// (docs/BRAND.md; D67), into packages/web/images/, which the build copies to the site's root. Run it
// after changing the icon or the preview's words, and commit what it writes:
//
//   node scripts/images.ts
//
// It needs Playwright's Chromium (pnpm exec playwright install chromium). The browser reaches only the
// files given here: anything else is refused.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "@playwright/test";

const web = fileURLToPath(new URL("../packages/web/", import.meta.url));
const out = join(web, "images");
const ORIGIN = "https://images.invalid";

const icon = readFileSync(join(web, "favicon.svg"), "utf8");
const letter = /<path[^>]*\/>/.exec(icon)?.[0];
if (!letter) throw new Error("images: favicon.svg has no path");
/** The icon with its letter smaller, inside the middle of the square: Android may cut an icon to a
 * circle, and keeps the middle 80% (a "maskable" icon). */
const maskable = icon.replace(
  letter,
  `<g transform="translate(16 16) scale(0.62) translate(-16 -16)">${letter}</g>`,
);

const fonts = [
  ["Archivo", 600, "archivo-latin-600-normal.woff2"],
  ["Archivo", 700, "archivo-latin-700-normal.woff2"],
  ["Archivo", 800, "archivo-latin-800-normal.woff2"],
  ["Inter", 600, "inter-latin-600-normal.woff2"],
  ["Source Serif 4", 400, "source-serif-4-latin-400-normal.woff2"],
] as const;
const faces = fonts
  .map(
    ([family, weight, file]) =>
      `@font-face{font-family:"${family}";font-weight:${String(weight)};src:url(/fonts/${file})}`,
  )
  .join("");

/** The link preview (1200 by 630): the first page's words, in its colours. */
const preview = `<!doctype html><meta charset="utf-8"><style>${faces}
*{margin:0;box-sizing:border-box}
body{width:1200px;height:630px;overflow:hidden;background:#102E25;padding:64px 72px;display:flex;flex-direction:column;justify-content:space-between;font-family:Inter}
.logo{display:flex;align-items:baseline;gap:14px}
.almond{font:800 44px Archivo;color:#F8F7F2;letter-spacing:-.01em}
.almond sup{font:600 .42em Archivo;vertical-align:super;margin-left:3px}
.transfer{font:600 22px Inter;letter-spacing:.16em;color:#DCFAAE}
.lite{font:700 19px Archivo;letter-spacing:.08em;text-transform:uppercase;color:#DCFAAE;border:2px solid #DCFAAE;padding:3px 10px 2px;margin-left:6px;align-self:center}
.badge{display:inline-block;font:700 21px Archivo;letter-spacing:.1em;text-transform:uppercase;color:#DCFAAE;border:3px solid #DCFAAE;padding:14px 22px}
h1{margin-top:34px;font:400 76px/1.06 "Source Serif 4";color:#F8F7F2;letter-spacing:-.01em}
.foot{font:600 24px Inter;color:#AEC9B8}
</style>
<div class="logo"><span class="almond">Almond<sup>™</sup></span><span class="transfer">TRANSFER</span><span class="lite">Lite</span></div>
<div><div class="badge">Post-quantum, end-to-end encryption</div><h1>Share files. Ask for files.<br>We can't open them.</h1></div>
<div class="foot">Free · Open source · No account</div>`;

const svgPage = (svg: string, size: number) =>
  `<!doctype html><style>*{margin:0}img{display:block;width:${String(size)}px;height:${String(size)}px}</style><img src="data:image/svg+xml,${encodeURIComponent(svg)}">`;

/** A PNG of `html`, `width` by `height`, served at ORIGIN with the fonts. */
async function shot(
  page: Page,
  html: string,
  width: number,
  height: number,
): Promise<Buffer> {
  await page.setViewportSize({ width, height });
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({ contentType: "text/html; charset=utf-8", body: html }),
  );
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => document.fonts.ready);
  const missing = await page.evaluate(
    (count) =>
      document.fonts.size === 0 ||
      [...document.fonts].filter((face) => face.status === "loaded").length ===
        count
        ? ""
        : "a font did not load",
    html.includes("@font-face") ? fonts.length : 0,
  );
  if (missing) throw new Error(`images: ${missing}`);
  await page.unroute(`${ORIGIN}/`);
  return page.screenshot({ type: "png" });
}

/** An .ico holding each PNG as it is, which every browser since 2009 reads. */
function ico(images: readonly (readonly [number, Buffer])[]): Buffer {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(([size, png], index) => {
    const at = 6 + 16 * index;
    head.writeUInt8(size % 256, at);
    head.writeUInt8(size % 256, at + 1);
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(png.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...images.map(([, png]) => png)]);
}

mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    const font = fonts.find(([, , file]) => url.pathname === `/fonts/${file}`);
    if (url.origin === ORIGIN && font)
      return route.fulfill({
        contentType: "font/woff2",
        body: readFileSync(join(web, "fonts", font[2])),
      });
    if (url.protocol === "data:") return route.fallback();
    return route.abort();
  });
  const sizes = new Map<number, Buffer>();
  for (const size of [16, 32, 48, 180, 192, 512])
    sizes.set(size, await shot(page, svgPage(icon, size), size, size));
  const at = (size: number) => sizes.get(size) ?? Buffer.alloc(0);
  writeFileSync(
    join(out, "favicon.ico"),
    ico([16, 32, 48].map((size) => [size, at(size)] as const)),
  );
  writeFileSync(join(out, "apple-touch-icon.png"), at(180));
  writeFileSync(join(out, "icon-192.png"), at(192));
  writeFileSync(join(out, "icon-512.png"), at(512));
  writeFileSync(
    join(out, "icon-maskable-512.png"),
    await shot(page, svgPage(maskable, 512), 512, 512),
  );
  writeFileSync(
    join(out, "og-image.png"),
    await shot(page, preview, 1200, 630),
  );
} finally {
  await browser.close();
}
console.log(`images: written to ${out}`);
