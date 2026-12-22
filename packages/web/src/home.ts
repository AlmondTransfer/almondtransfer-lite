// The first page: two tabs, Share files and Ask for files, each at its own address, so a link can open
// either one. The green column beside them is the same for both, and says what the site does (D71).
import { h, type Child } from "./dom.ts";
import { page, pqMark } from "./layout.ts";
import { sourceUrl } from "./product.ts";
import { inboxes, shares } from "./store.ts";

const TABS = [
  ["/", "Share files"],
  ["/ask", "Ask for files"],
] as const;

/** Draws the first page with the tab at `path` open. */
export function homePage(
  path: (typeof TABS)[number][0],
  title: string,
  main: Child[],
): void {
  page({
    title,
    side: [
      pqMark(),
      h(
        "h1",
        { class: "title" },
        h("span", { class: "title-line" }, "Share files. Ask for files."),
        " ",
        h("span", { class: "title-line" }, "We can't open them."),
      ),
      h(
        "h2",
        { class: "lede" },
        "Share files with one link, or ask anyone to send theirs to your private inbox. Files are encrypted on the device before they leave it.",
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
        ...TABS.map(([href, label]) =>
          h(
            "a",
            {
              attrs: { href, ...(href === path && { "aria-current": "page" }) },
            },
            label,
          ),
        ),
      ),
      ...main,
    ],
  });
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
