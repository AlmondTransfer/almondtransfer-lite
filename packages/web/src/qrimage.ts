// Draws a QR code as an SVG image, built element by element (no markup is parsed). Black on white,
// with the four-module light margin ("quiet zone") that scanners expect.
import { encodeQr } from "./qr.ts";

const SVG = "http://www.w3.org/2000/svg";
const MARGIN = 4;

export function qrImage(text: string, label: string): SVGSVGElement {
  const qr = encodeQr(new TextEncoder().encode(text));
  const side = qr.size + 2 * MARGIN;
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", `0 0 ${String(side)} ${String(side)}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", label);
  svg.setAttribute("shape-rendering", "crispEdges");
  const paper = document.createElementNS(SVG, "rect");
  paper.setAttribute("width", String(side));
  paper.setAttribute("height", String(side));
  paper.setAttribute("fill", "#fff");
  // One rectangle per run of dark modules in a row.
  let d = "";
  for (let y = 0; y < qr.size; y++) {
    let x = 0;
    while (x < qr.size) {
      if (qr.modules[y * qr.size + x] !== 1) {
        x++;
        continue;
      }
      let run = 1;
      while (x + run < qr.size && qr.modules[y * qr.size + x + run] === 1)
        run++;
      d += `M${String(x + MARGIN)} ${String(y + MARGIN)}h${String(run)}v1h-${String(run)}z`;
      x += run;
    }
  }
  const ink = document.createElementNS(SVG, "path");
  ink.setAttribute("d", d);
  ink.setAttribute("fill", "#000");
  svg.append(paper, ink);
  return svg;
}
