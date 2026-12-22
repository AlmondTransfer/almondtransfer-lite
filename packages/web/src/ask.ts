// Screen 1 (PRODUCT.md): ask for files, then the two links.
import {
  createRequest,
  privateLink,
  requestLink,
  type Api,
  type CreatedRequest,
} from "@almondtransfer-lite/client";
import { toBase64url } from "@almondtransfer-lite/crypto";
import { defaultPlan } from "@almondtransfer-lite/server/plan";
import { h, fill, icons } from "./dom.ts";
import {
  choices,
  chosen,
  duration,
  first,
  noteFields,
  optionsBox,
} from "./form.ts";
import { armHumanCheck, humanToken } from "./human.ts";
import { button, copy, page, pqMark, status } from "./layout.ts";
import { holdPage } from "./leave.ts";
import { passwordShown, qrCode, shareSheet } from "./links.ts";
import { passwordSection } from "./password.ts";
import { sourceUrl } from "./product.ts";
import { encodeSecret, saveInbox, savedInboxes } from "./store.ts";
import { codeOf, plural, problem, size, timeLeft } from "./words.ts";

const plan = defaultPlan;

/** What is chosen at first (D64). */
const PREFERRED = {
  expiresIn: 24 * 3600,
  maxBytes: 1024 ** 3,
  maxFiles: 25,
  downloadsPerFile: 3,
} as const;
export function askPage(api: Api): void {
  armHumanCheck();
  const keepHint = h("p", { class: "hint" });
  const showKeep = (seconds: number) => {
    keepHint.textContent = `Files are kept for ${timeLeft(seconds * 1000)} after they arrive.`;
  };
  showKeep(first(PREFERRED.expiresIn, plan.expiresIn));
  const note = noteFields({
    name: "Q4 receipts",
    message: "Please send your 2025 tax documents.",
  });
  const said = status();
  const password = passwordSection(
    "Your inbox will open only with your inbox link and this password.",
    "Save it now, with your inbox link.",
  );
  const submit = button(
    "Create my links",
    "main",
    () => {
      form.requestSubmit();
    },
    icons.arrow(),
    "btn-block ask",
  );
  submit.type = "submit";

  const form = h(
    "form",
    {
      on: {
        change: () => {
          showKeep(chosen(form, "expiresIn"));
        },
        submit: (event) => {
          event.preventDefault();
          void ask();
        },
      },
    },
    optionsBox(
      ...note.fields,
      password.section,
      h(
        "div",
        { class: "choices" },
        choices(
          "expiresIn",
          "Link works for",
          plan.expiresIn,
          PREFERRED.expiresIn,
          duration,
          keepHint,
        ),
        choices(
          "maxFiles",
          "Files allowed",
          plan.maxFiles,
          PREFERRED.maxFiles,
          String,
          h("p", { class: "hint" }, "Each file in a folder counts."),
        ),
        choices(
          "maxBytes",
          "Total size limit",
          plan.maxBytes,
          PREFERRED.maxBytes,
          size,
        ),
        choices(
          "downloadsPerFile",
          "Downloads allowed",
          plan.downloadsPerFile,
          PREFERRED.downloadsPerFile,
          String,
        ),
      ),
    ),
    submit,
    h(
      "p",
      { class: "under-btn" },
      "You'll get a link to send, and a private link to your inbox.",
    ),
    said,
    h("p", { class: "note" }, "No account. Nothing to install."),
  );

  async function ask() {
    const chosenPassword = password.value();
    if (chosenPassword === null) {
      said.textContent = "";
      return;
    }
    submit.disabled = true;
    said.textContent = "Making your links…";
    let check: string | undefined;
    try {
      check = await humanToken(() => {
        said.textContent = "Checking that you're a person…";
      });
    } catch (error) {
      submit.disabled = false;
      said.textContent = problem(codeOf(error));
      return;
    }
    said.textContent = "Making your links…";
    const choice = {
      ...note.values(),
      expiresIn: chosen(form, "expiresIn"),
      maxBytes: chosen(form, "maxBytes"),
      maxFiles: chosen(form, "maxFiles"),
      downloadsPerFile: chosen(form, "downloadsPerFile"),
    };
    let created: CreatedRequest;
    try {
      created = await createRequest(
        api,
        chosenPassword === undefined
          ? choice
          : { ...choice, password: chosenPassword },
        check,
      );
    } catch (error) {
      submit.disabled = false;
      said.textContent = problem(codeOf(error));
      return;
    }
    saveInbox({
      id: created.requestId,
      secret: encodeSecret(created.secret),
      ...(created.password && {
        password: true,
        root: toBase64url(created.root),
      }),
      name: choice.name,
      createdAt: Date.now(),
      expiresAt: created.expiresAt,
      keepFor: choice.expiresIn * 1000,
      maxFiles: choice.maxFiles,
      maxBytes: choice.maxBytes,
    });
    created.root.fill(0);
    readyPage(created, choice, chosenPassword);
  }

  const saved = savedInboxes();
  page({
    // The tab's words, and the first page's title in search results (D67).
    title: "Ask for files securely, with post-quantum encryption",
    side: [
      pqMark(),
      h(
        "h1",
        { class: "title" },
        h("span", { class: "title-line" }, "Ask for files."),
        " ",
        h("span", { class: "title-line" }, "Only you can open them."),
      ),
      h(
        "p",
        { class: "lede" },
        "Send a link to anyone. They upload files or whole folders, encrypted on their device first.",
      ),
    ],
    extra: [
      // What the code makes true (PRODUCT.md, "What it may say"; D63).
      h(
        "dl",
        { class: "zero" },
        zero("Zero knowledge", "We can't open your files. Only you can."),
        zero("Zero login", "No account, no sign-up. Just a link."),
        zero(
          "Zero tracking",
          "No ads, no trackers, no cookies that follow you.",
        ),
        zero("Zero installs", "Nothing to download, for you or the sender."),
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
      ),
      saved.length > 0 &&
        h(
          "nav",
          {
            class: "saved",
            attrs: { "aria-label": "Your inboxes on this browser" },
          },
          h("p", { class: "eyebrow is-quiet" }, "Your inboxes on this browser"),
          h(
            "ul",
            {},
            ...saved.map((inbox) =>
              h(
                "li",
                {},
                h(
                  "a",
                  { attrs: { href: `/o/${inbox.id}` } },
                  inbox.name || "Unnamed request",
                ),
              ),
            ),
          ),
        ),
    ],
    main: [form],
  });
}

/** One of the promises on the first page: a title, and a line under it. */
const zero = (title: string, ...line: (string | HTMLElement)[]) =>
  h("div", {}, h("dt", {}, title), h("dd", {}, ...line));

function readyPage(
  created: CreatedRequest,
  choice: {
    name: string;
    expiresIn: number;
    maxFiles: number;
    maxBytes: number;
    downloadsPerFile: number;
  },
  password: string | undefined,
): void {
  const origin = location.origin;
  const shareLink = requestLink(origin, created.requestId, created.linkKey);
  const inboxLink = privateLink(
    origin,
    created.requestId,
    created.secret,
    created.password,
  );
  created.secret.fill(0);
  created.linkKey.fill(0);
  // Asks before the page is left until the inbox link, and the password if there is one, are copied:
  // the password is never shown again, and the link only where this browser remembers the inbox (D62).
  const release = holdPage();
  const unsaved = new Set(
    password === undefined ? ["link"] : ["link", "password"],
  );
  const saved = (what: string) => {
    unsaved.delete(what);
    if (unsaved.size === 0) release();
  };

  const shareText = h(
    "p",
    { class: "linktext", attrs: { id: "share-link" } },
    shareLink,
  );
  const inboxText = h(
    "p",
    { class: "linktext", attrs: { id: "inbox-link" } },
    inboxLink,
  );
  const shareButton = button(
    "Copy link to share",
    "main",
    () => void copy(shareLink, shareButton, shareText),
    icons.copy(),
  );
  const inboxButton = button(
    "Copy inbox link",
    "lime",
    () => {
      void copy(inboxLink, inboxButton, inboxText).then((copied) => {
        if (copied) saved("link");
      });
    },
    icons.copy(),
  );
  const passwordParts =
    password === undefined
      ? null
      : passwordShown(password, "inbox-password", "lime", () => {
          saved("password");
        });
  // Both are of the link to share, never of the inbox link.
  const qr = qrCode(shareLink, "the link to share");
  const sheet = shareSheet(choice.name || "Send me files", shareLink);

  const summary = [
    `Works for ${timeLeft(choice.expiresIn * 1000)}`,
    `up to ${plural(choice.maxFiles, "file")}`,
    `${size(choice.maxBytes)} total`,
    plural(choice.downloadsPerFile, "download"),
    password !== undefined && "password on",
  ]
    .filter((item) => item !== false)
    .map((item) => item.replaceAll(" ", "\u00a0")) // each item on one line
    .join(" · ");

  const main = page({
    title: "Your two links",
    side: [
      h("div", { class: "done-mark", attrs: { "aria-hidden": "true" } }),
      h("p", { class: "eyebrow is-quiet" }, "Your links"),
      h(
        "h1",
        { class: "title" },
        "Ready. Send the first link, keep the second.",
      ),
      h("p", { class: "lede" }, summary),
    ],
    extra: [
      h(
        "ol",
        { class: "steps" },
        h(
          "li",
          {},
          h(
            "span",
            {},
            h("b", {}, "Share the first link."),
            " People use it to send you files.",
          ),
        ),
        h(
          "li",
          { class: "is-private" },
          h(
            "span",
            {},
            h("b", {}, "Keep the second link to yourself."),
            " It is your inbox: only it opens the files.",
          ),
        ),
      ),
    ],
    main: [],
  });
  fill(
    main,
    h(
      "section",
      { class: "share", attrs: { "aria-labelledby": "share-title" } },
      h(
        "div",
        { class: "card-head" },
        h("span", { class: "tag" }, "1 · Share"),
        h(
          "h2",
          { class: "card-title", attrs: { id: "share-title" } },
          "Link to share",
        ),
      ),
      h(
        "p",
        { class: "card-text" },
        "Send it to the people who have your files. With it they can send files, but they can't open anything.",
      ),
      shareText,
      h("div", { class: "card-actions" }, shareButton, sheet, qr.toggle),
      qr.box,
    ),
    h(
      "section",
      { class: "inbox-card", attrs: { "aria-labelledby": "inbox-title" } },
      h(
        "div",
        { class: "card-head" },
        h("span", { class: "tag" }, "2 · Keep private"),
        h(
          "h2",
          { class: "card-title", attrs: { id: "inbox-title" } },
          "Your inbox link",
        ),
      ),
      h(
        "p",
        { class: "keep-warn" },
        icons.warn(),
        passwordParts
          ? h(
              "span",
              {},
              h("b", {}, "Save this link and your password now."),
              " If you lose either and this browser forgets, nobody can open your files, not even us.",
            )
          : h(
              "span",
              {},
              h("b", {}, "Save this link now."),
              " If you lose it and this browser forgets, nobody can open your files, not even us.",
            ),
      ),
      passwordParts
        ? h(
            "p",
            { class: "card-text" },
            "It opens your files on any device, with your password. ",
            h("b", {}, "Don't share them."),
            " A password manager is a good place for both. On this browser, your inbox also opens by itself.",
          )
        : h(
            "p",
            { class: "card-text" },
            "It opens your files on any device. ",
            h("b", {}, "Don't share it."),
            " A password manager is a good place for it. On this browser, your inbox also opens by itself.",
          ),
      inboxText,
      passwordParts?.field,
      h(
        "div",
        { class: "card-actions" },
        inboxButton,
        passwordParts?.copyButton,
        h(
          "a",
          {
            class: "lime-link",
            attrs: {
              href: `/o/${created.requestId}`,
              target: "_blank",
              rel: "noopener noreferrer",
            },
          },
          "Open your inbox",
          h("span", { class: "vh" }, " (opens in a new tab)"),
          icons.arrow(),
        ),
      ),
    ),
    // A new page, so it asks first while the inbox link is not yet copied (D62).
    h(
      "p",
      { class: "more" },
      h(
        "a",
        { class: "btn-quiet", attrs: { href: "/" } },
        "Ask for more files",
      ),
    ),
  );
}
