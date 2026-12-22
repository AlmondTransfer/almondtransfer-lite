// The first page: two tabs, Share files and Ask for files, each at its own address, so a link can open
// either one. The green column beside them is the same for both, and says what the site does (D71).
import { h, fill, type Child } from "./dom.ts";
import { page, pqMark, titled } from "./layout.ts";
import { sourceUrl } from "./product.ts";
import { inboxes, shares } from "./store.ts";

const TABS = {
  "/": {
    label: "Share files",
    title: "Share files securely or ask for them, with post-quantum encryption",
  },
  "/ask": {
    label: "Ask for files",
    title: "Ask for files securely, with post-quantum encryption",
  },
} as const;
type Path = keyof typeof TABS;
const PATHS = Object.keys(TABS) as Path[];

/**
 * Draws the first page with the tab at `path` open. Choosing the other one changes the form and nothing
 * else on the page. `make` makes each form when its tab is first opened; it then keeps what is in it. A
 * form at work says so (`working`, form.ts), and a tab chosen then is loaded as a page of its own.
 */
export function homePage(
  path: Path,
  make: Record<Path, () => HTMLFormElement>,
): void {
  const forms: Partial<Record<Path, HTMLFormElement>> = {};
  const panel = h("div");
  let open = path;
  const canSwitch = () =>
    panel.isConnected && forms[open]?.dataset["working"] === undefined;
  const links = PATHS.map((at) =>
    h(
      "a",
      {
        attrs: { href: at },
        on: {
          click: (event) => {
            const { metaKey, ctrlKey, shiftKey, altKey } = event as MouseEvent;
            // With a key held, the browser opens it in a new tab or window.
            if (metaKey || ctrlKey || shiftKey || altKey || !canSwitch())
              return;
            event.preventDefault();
            if (at === open) return;
            history.pushState(null, "", at);
            show(at);
          },
        },
      },
      TABS[at].label,
    ),
  );
  const show = (at: Path) => {
    open = at;
    titled(TABS[at].title);
    // Phones share this address, not the one in the address bar.
    document
      .querySelector("link[rel=canonical]")
      ?.setAttribute("href", new URL(at, location.origin).href);
    for (const [index, link] of links.entries())
      if (PATHS[index] === at) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    fill(panel, (forms[at] ??= make[at]()));
  };
  // Back and Forward. Once the page shows something else, such as the new links, they load the tab.
  window.onpopstate = () => {
    const at = PATHS.find((each) => each === location.pathname);
    if (at && canSwitch()) show(at);
    else location.reload();
  };
  page({
    title: TABS[path].title,
    side: [
      pqMark(),
      h("h1", { class: "title" }, "Share and receive files privately."),
      h(
        "h2",
        { class: "lede" },
        "Share files with a link, or ask for the ones you need. End-to-end encrypted, and built so not even we could open them with a quantum computer.",
      ),
    ],
    extra: [
      promises(),
      saved(
        "Your shared files on this browser",
        shares
          .live()
          .map(({ id, name }) => [`/m/${id}`, name || "Unnamed files"]),
      ),
      saved(
        "Your inboxes on this browser",
        inboxes
          .live()
          .map(({ id, name }) => [`/o/${id}`, name || "Unnamed request"]),
      ),
    ],
    main: [
      h(
        "nav",
        { class: "tabs", attrs: { "aria-label": "Share or ask" } },
        ...links,
      ),
      panel,
    ],
  });
  show(path);
}

/** What the code makes true (PRODUCT.md, "What it may say"; D63). */
function promises(): HTMLElement {
  const zero = (title: string, ...line: Child[]) =>
    h("div", {}, h("dt", {}, title), h("dd", {}, ...line));
  return h(
    "dl",
    { class: "zero" },
    zero(
      "Zero knowledge",
      "We can't open your files. Only someone with the right link can.",
    ),
    zero("Zero login", "No account, no sign-up. Just a link."),
    zero("Zero tracking", "No ads, no trackers, no cookies that follow you."),
    zero("Zero installs", "Nothing to download, for you or for them."),
    zero(
      "Zero leftovers",
      "Files delete themselves after the time you choose.",
    ),
    zero(
      "Zero cost",
      "Free and ",
      h(
        "a",
        {
          attrs: {
            href: sourceUrl,
            target: "_blank",
            rel: "noopener noreferrer",
          },
        },
        "open source",
      ),
      ".",
    ),
  );
}

/** Links to what this browser remembers, if there is any. */
const saved = (title: string, links: [href: string, name: string][]) =>
  links.length > 0 &&
  h(
    "nav",
    { class: "saved", attrs: { "aria-label": title } },
    h("p", { class: "eyebrow is-quiet" }, title),
    h(
      "ul",
      {},
      ...links.map(([href, name]) =>
        h("li", {}, h("a", { attrs: { href } }, name)),
      ),
    ),
  );
