// Chooses the screen from the address. A link's secret part, after #, is read once and then removed
// from the address bar and history (FORMAT.md section 2).
import { apiAt } from "@almondtransfer-lite/client";
import { askPage } from "./ask.ts";
import { h } from "./dom.ts";
import { faqPage } from "./faq.ts";
import { howPage } from "./how.ts";
import { inboxPage } from "./inbox.ts";
import { page } from "./layout.ts";
import { privacyPage, termsPage } from "./legal.ts";
import { operator } from "./operator.ts";
import { reportPage } from "./report.ts";
import { sendPage } from "./send.ts";

const api = apiAt("");
const path = location.pathname;
const fragment = location.hash.slice(1);
if (location.hash !== "") history.replaceState(null, "", path);
// A link opened in this tab that differs only after # does not reload the page: read it afresh.
addEventListener("hashchange", () => {
  location.reload();
});

const link = /^\/([ro])\/([A-Za-z0-9_-]{22})$/.exec(path);

async function route(): Promise<void> {
  if (path === "/") askPage(api);
  else if (path === "/how") howPage();
  else if (path === "/faq") faqPage();
  else if (path === "/report") reportPage(api, fragment);
  else if (path === "/terms" && operator) termsPage(operator);
  else if (path === "/privacy" && operator) privacyPage(operator);
  else if (link?.[1] === "r" && link[2]) await sendPage(api, link[2], fragment);
  else if (link?.[1] === "o" && link[2])
    await inboxPage(api, link[2], fragment);
  else
    page({
      title: "Not found",
      side: [h("h1", { class: "title" }, "Not found")],
      main: [
        h(
          "p",
          { class: "sent-text" },
          "There is nothing here. Check the link.",
        ),
        h(
          "p",
          { class: "note" },
          h("a", { attrs: { href: "/" } }, "Ask for files"),
        ),
      ],
    });
}

void route().finally(() => {
  // Browser tests wait for this, to know the page is drawn.
  document.documentElement.dataset["ready"] = "true";
});
