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
  /** GitHub's mark, as GitHub publishes it (github.com/logos), in one colour. */
  github: () =>
    icon(
      [
        "M41.4395 69.3848C28.8066 67.8535 19.9062 58.7617 19.9062 46.9902C19.9062 42.2051 21.6289 37.0371 24.5 33.5918C23.2559 30.4336 23.4473 23.7344 24.8828 20.959C28.7109 20.4805 33.8789 22.4902 36.9414 25.2656C40.5781 24.1172 44.4062 23.543 49.0957 23.543C53.7852 23.543 57.6133 24.1172 61.0586 25.1699C64.0254 22.4902 69.2891 20.4805 73.1172 20.959C74.457 23.543 74.6484 30.2422 73.4043 33.4961C76.4668 37.1328 78.0937 42.0137 78.0937 46.9902C78.0937 58.7617 69.1934 67.6621 56.3691 69.2891C59.623 71.3945 61.8242 75.9883 61.8242 81.252L61.8242 91.2051C61.8242 94.0762 64.2168 95.7031 67.0879 94.5547C84.4102 87.9512 98 70.6289 98 49.1914C98 22.1074 75.9883 6.69539e-07 48.9043 4.309e-07C21.8203 1.92261e-07 -1.9479e-07 22.1074 -4.3343e-07 49.1914C-6.20631e-07 70.4375 13.4941 88.0469 31.6777 94.6504C34.2617 95.6074 36.75 93.8848 36.75 91.3008L36.75 83.6445C35.4102 84.2188 33.6875 84.6016 32.1562 84.6016C25.8398 84.6016 22.1074 81.1563 19.4277 74.7441C18.375 72.1602 17.2266 70.6289 15.0254 70.3418C13.877 70.2461 13.4941 69.7676 13.4941 69.1934C13.4941 68.0449 15.4082 67.1836 17.3223 67.1836C20.0977 67.1836 22.4902 68.9063 24.9785 72.4473C26.8926 75.2227 28.9023 76.4668 31.2949 76.4668C33.6875 76.4668 35.2187 75.6055 37.4199 73.4043C39.0469 71.7773 40.291 70.3418 41.4395 69.3848Z",
      ],
      "0 0 98 96",
    ),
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
  mail: () => icon(["M1.75 3.5h12.5v9H1.75z", "M2 4l6 5 6-5"]),
  plus: () => icon(["M12 5v14M5 12h14"], "0 0 24 24"),
  upload: () =>
    icon(["M24 31V7M14 17l10-10 10 10", "M6 27v14h36V27"], "0 0 48 48"),
};
