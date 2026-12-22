// Design B (PRODUCT.md): a green column with the words, and the action beside it. On a phone the green
// parts sit above and below the action.
import { h, fill, icons, type icon } from "./dom.ts";
import { operator } from "./operator.ts";
import { productName, sourceUrl } from "./product.ts";

type Child = Parameters<typeof fill>[1];

export const app = (): HTMLElement => {
  const root = document.getElementById("app");
  if (!root) throw new Error("no #app element");
  return root;
};

/** A link to the code, which opens in a new tab. */
const toSource = (attrs: Record<string, string>, ...children: Child[]) =>
  h(
    "a",
    {
      attrs: {
        href: sourceUrl,
        target: "_blank",
        rel: "noopener noreferrer",
        ...attrs,
      },
    },
    ...children,
  );

/** The Almond Transfer logo, this product's tag, and a link to the code. */
export function logo(): HTMLElement {
  return h(
    "header",
    { class: "brand" },
    h(
      "a",
      {
        class: "logo",
        attrs: { href: "/", "aria-label": "Almond Transfer Lite, home" },
      },
      h("span", { class: "logo-almond" }, "Almond", h("sup", {}, "™")),
      h("span", { class: "logo-transfer" }, "TRANSFER"),
    ),
    h("span", { class: "lite", attrs: { "aria-hidden": "true" } }, "Lite"),
    toSource(
      { class: "source", "aria-label": "View source on GitHub" },
      icons.github(),
      h("span", { class: "source-text" }, "View source"),
    ),
  );
}

function footer(): HTMLElement {
  return h(
    "footer",
    { class: "foot" },
    h(
      "a",
      { attrs: { href: "https://almondtransfer.com" } },
      "By Almond Transfer",
    ),
    h("a", { attrs: { href: "/how" } }, "How it works"),
    h("a", { attrs: { href: "/faq" } }, "Frequently asked questions"),
    h("a", { attrs: { href: "/report" } }, "Report abuse"),
    toSource({}, "View source"),
    operator && h("a", { attrs: { href: "/terms" } }, "Terms"),
    operator && h("a", { attrs: { href: "/privacy" } }, "Privacy"),
  );
}

export interface Parts {
  title: string;
  side: Child[];
  extra?: Child[];
  main: Child[];
}

export function titled(title: string): void {
  document.title = `${title} — ${productName}`;
}

/** Draws a page. Returns the main column, which the page fills as it changes. */
export function page(parts: Parts): HTMLElement {
  titled(parts.title);
  const main = h("div", { class: "main-inner" }, ...parts.main);
  fill(
    app(),
    h(
      "div",
      { class: "side" },
      logo(),
      h(
        "div",
        { class: "side-mid" },
        h("div", { class: "side-body" }, ...parts.side),
        parts.extra && h("div", { class: "side-extra" }, ...parts.extra),
      ),
      footer(),
    ),
    h("main", { class: "main", attrs: { id: "main" } }, main),
  );
  return main;
}

/** What protects the files, said plainly at the top of the pages people start from. */
export const pqMark = () =>
  h("p", { class: "pq" }, "Post-quantum, end-to-end encryption");

/** A button with an icon after its label. */
export function button(
  label: string,
  kind: "main" | "quiet" | "dark" | "lime" | "faint" | "text",
  onClick: () => void,
  iconAfter?: ReturnType<typeof icon>,
  extra = "",
): HTMLButtonElement {
  return h(
    "button",
    {
      class: `btn-${kind} ${extra}`.trim(),
      attrs: { type: "button" },
      on: { click: onClick },
    },
    label,
    iconAfter,
  );
}

/** Copies text, and says so on the button for two seconds. Without the clipboard, selects the text. */
export async function copy(
  text: string,
  from: HTMLButtonElement,
  shown?: Element,
): Promise<boolean> {
  const label = from.childNodes[0];
  try {
    await navigator.clipboard.writeText(text);
    if (label) {
      const before = label.textContent;
      label.textContent = "Copied";
      setTimeout(() => {
        label.textContent = before;
      }, 2000);
    }
    return true;
  } catch {
    if (shown) getSelection()?.selectAllChildren(shown);
    return false;
  }
}

/** A line that tells assistive technology what changed. */
export function status(text = ""): HTMLElement {
  return h("p", { class: "note", attrs: { role: "status" } }, text);
}

/**
 * A password box with a button that shows or hides what is in it. `shown` is how it starts. The box
 * never leaves the page: no autocomplete name a browser would sync, no spelling check that sends it.
 */
export function passwordField(input: HTMLInputElement, shown: boolean) {
  for (const [name, value] of Object.entries({
    autocomplete: "off",
    autocapitalize: "off",
    spellcheck: "false",
  }))
    input.setAttribute(name, value);
  const toggle = h("button", {
    class: "pw-eye",
    attrs: { type: "button" },
    on: {
      click: () => {
        show(input.type === "password");
      },
    },
  });
  const show = (on: boolean) => {
    input.type = on ? "text" : "password";
    toggle.setAttribute("aria-label", on ? "Hide password" : "Show password");
    toggle.setAttribute("aria-pressed", String(on));
    toggle.replaceChildren(on ? icons.eyeOff() : icons.eye());
  };
  show(shown);
  return h("div", { class: "pw-field" }, input, toggle);
}

/**
 * A button that asks once more, in its place, before it acts. `asking`, if given, holds the box while
 * its question waits for an answer, and `answered` is called when the question is put away.
 */
export function askFirst(ask: {
  look: "faint" | "text";
  label: string;
  question?: string;
  yes: string;
  no: string;
  stop?: boolean;
  act: () => Promise<void>;
  failed: (error: unknown) => void;
  asking?: Set<HTMLElement>;
  answered?: (box: HTMLElement) => void;
}): HTMLElement {
  const box = h("div", {
    class: ask.look === "faint" ? "confirm" : "dlv-remove",
  });
  const make = (label: string, stop: boolean, onClick: () => void) =>
    h(
      "button",
      {
        class:
          `${ask.look === "faint" ? "btn-faint" : "text-btn"} ${stop ? "is-stop" : ""}`.trim(),
        attrs: { type: "button" },
        on: { click: onClick },
      },
      label,
    );
  const reset = () => {
    fill(
      box,
      make(ask.label, ask.look === "faint" && ask.stop === true, question),
    );
    ask.answered?.(box);
  };
  const question = () => {
    ask.asking?.add(box);
    fill(
      box,
      ask.question !== undefined &&
        h("p", { class: "side-hint" }, ask.question),
      make(ask.yes, ask.stop === true, () => {
        ask.asking?.delete(box);
        ask.act().catch((error: unknown) => {
          ask.failed(error);
          reset();
        });
      }),
      " ",
      make(ask.no, false, reset),
    );
  };
  reset();
  return box;
}
