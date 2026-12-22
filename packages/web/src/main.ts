// Chooses the screen from the address. A link's secret part, after #, is read once and then removed
// from the address bar and history (FORMAT.md section 2).
import { apiAt } from "@almondtransfer-lite/client";
import { askForm } from "./ask.ts";
import { h } from "./dom.ts";
import { emailsPage } from "./emails.ts";
import { faqPage } from "./faq.ts";
import { homePage } from "./home.ts";
import { howPage } from "./how.ts";
import { inboxPage } from "./inbox.ts";
import { page } from "./layout.ts";
import { privacyPage, termsPage } from "./legal.ts";
import { managePage } from "./manage.ts";
import { operator } from "./operator.ts";
import { reportPage } from "./report.ts";
import { sendPage } from "./send.ts";
import { shareForm } from "./share.ts";
import { sharedPage } from "./shared.ts";

const api = apiAt("");
const path = location.pathname;
const fragment = location.hash.slice(1);
if (location.hash !== "") history.replaceState(null, "", path);
// A link opened in this tab that differs only after # does not reload the page: read it afresh.
addEventListener("hashchange", () => {
  location.reload();
});

const [, kind, id = ""] = /^\/([rosme])\/([A-Za-z0-9_-]{22})$/.exec(path) ?? [];

const home = (at: "/" | "/ask") => {
  homePage(at, {
    "/": () =>
      shareForm(api, () => {
        home("/");
      }),
    "/ask": () => askForm(api),
  });
};

async function route(): Promise<void> {
  if (path === "/" || path === "/ask") home(path);
  else if (path === "/how") howPage();
  else if (path === "/faq") faqPage();
  else if (path === "/report") reportPage(api, fragment);
  else if (path === "/terms" && operator) termsPage(operator);
  else if (path === "/privacy" && operator) privacyPage(operator);
  else if (kind === "r") await sendPage(api, id, fragment);
  else if (kind === "o") await inboxPage(api, id, fragment);
  else if (kind === "s") await sharedPage(api, id, fragment);
  else if (kind === "m") await managePage(api, id);
  else if (kind === "e") emailsPage(api, id, fragment);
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
          h("a", { attrs: { href: "/" } }, "Back to the start"),
        ),
      ],
    });
}

void route().finally(() => {
  // Browser tests wait for this, to know the page is drawn.
  document.documentElement.dataset["ready"] = "true";
});
