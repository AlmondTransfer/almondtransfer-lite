// Builds the pages from elements and text nodes only. Nothing here, or anywhere in the app, parses a
// string as HTML: names and messages come from strangers, and the page's policy refuses it anyway.

export type Child = Node | string | number | false | null | undefined;

interface Props {
  class?: string;
  /** Attributes, set as text. */
  attrs?: Record<string, string>;
  on?: Partial<Record<keyof HTMLElementEventMap, (event: Event) => void>>;
}

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (props.class) element.className = props.class;
  for (const [name, value] of Object.entries(props.attrs ?? {}))
    element.setAttribute(name, value);
  for (const [type, listener] of Object.entries(props.on ?? {}))
    element.addEventListener(type, listener);
  append(element, ...children);
  return element;
}

export function append(parent: Node, ...children: Child[]): void {
  for (const child of children) {
    if (child === false || child === null || child === undefined) continue;
    parent.appendChild(
      typeof child === "string" || typeof child === "number"
        ? document.createTextNode(String(child))
        : child,
    );
  }
}

/** Replaces an element's children. */
export function fill(parent: Element, ...children: Child[]): void {
  parent.replaceChildren();
  append(parent, ...children);
}

const SVG = "http://www.w3.org/2000/svg";

/** A line icon from path data, hidden from screen readers. */
export function icon(paths: readonly string[], viewBox = "0 0 16 16") {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", viewBox);
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  for (const d of paths) {
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}

export const icons = {
  arrow: () => icon(["M3 10h13M11 5l5 5-5 5"], "0 0 20 20"),
  copy: () => icon(["M5.5 5.5h8v8h-8z", "M10.5 5.5v-3h-8v8h3"]),
  download: () => icon(["M8 2v9M4 7l4 4 4-4M2.5 14h11"]),
  file: () => icon(["M6 2.75h8l4 4v14.5H6z", "M14 2.75v4h4"], "0 0 24 24"),
  qr: () =>
    icon([
      "M2.5 2.5h4v4h-4z",
      "M9.5 2.5h4v4h-4z",
      "M2.5 9.5h4v4h-4z",
      "M9.5 9.5h1.5v1.5M13.5 9.5v4h-4",
    ]),
  share: () => icon(["M8 10V2M5 5l3-3 3 3", "M5.5 7.5h-3v6.5h11V7.5h-3"]),
  warn: () =>
    icon(["M10 2.5 18 17H2z", "M10 8v4.5", "M10 14.5v.5"], "0 0 20 20"),
  lock: () =>
    icon(["M4.5 7.5h11v9h-11z", "M7 7.5V5.25a3 3 0 0 1 6 0V7.5"], "0 0 20 20"),
  eye: () =>
    icon([
      "M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z",
      "M8 6a2 2 0 1 0 0 4 2 2 0 1 0 0-4z",
    ]),
  eyeOff: () =>
    icon([
      "M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z",
      "M8 6a2 2 0 1 0 0 4 2 2 0 1 0 0-4z",
      "M2.5 2.5l11 11",
    ]),
  folder: () => icon(["M2.75 5.75h6.5l2 2.5h10v12H2.75z"], "0 0 24 24"),
  plus: () => icon(["M12 5v14M5 12h14"], "0 0 24 24"),
  upload: () =>
    icon(["M24 31V7M14 17l10-10 10 10", "M6 27v14h36V27"], "0 0 48 48"),
};
