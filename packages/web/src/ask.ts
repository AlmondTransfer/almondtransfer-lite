// Ask for files (PRODUCT.md, screen 1), then the two links.
import {
  askForEmail,
  createRequest,
  privateLink,
  requestLink,
  type Api,
  type CreatedRequest,
} from "@almondtransfer-lite/client";
import { toBase64url } from "@almondtransfer-lite/crypto";
import { defaultPlan } from "@almondtransfer-lite/server/plan";
import { h, icons } from "./dom.ts";
import {
  choices,
  chosen,
  duration,
  first,
  noteFields,
  optionsBox,
  working,
} from "./form.ts";
import { armHumanCheck, humanToken } from "./human.ts";
import { button, copy, page, status } from "./layout.ts";
import { holdPage } from "./leave.ts";
import {
  emailLink,
  linkActions,
  passwordShown,
  qrCode,
  shareSheet,
} from "./links.ts";
import { passwordSection } from "./password.ts";
import { encodeSecret, inboxes } from "./store.ts";
import { keepUnsent } from "./upload.ts";
import { codeOf, endsAt, plural, problem, size, timeLeft } from "./words.ts";

const plan = defaultPlan;

/** What is chosen at first (D64). */
const PREFERRED = {
  expiresIn: 24 * 3600,
  maxBytes: 1024 ** 3,
  maxFiles: 25,
  downloadsPerFile: 3,
} as const;

/** The form on the Ask for files tab. */
export function askForm(api: Api): HTMLFormElement {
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
      "You'll get a private link to your inbox, and a link to send.",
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
    working(form, true);
    said.textContent = "Making your links…";
    let check: string | undefined;
    try {
      check = await humanToken(() => {
        said.textContent = "Checking that you're a person…";
      });
    } catch (error) {
      submit.disabled = false;
      working(form, false);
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
      working(form, false);
      said.textContent = problem(codeOf(error));
      return;
    }
    const kept = inboxes.save({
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
    readyPage(api, created, choice, chosenPassword, kept);
  }

  return form;
}

/** An email when files arrive (D75): the address, and a button that sends it a first email to confirm it. */
function emailSignUp(
  api: Api,
  { requestId, root }: CreatedRequest,
  kept: boolean,
  asked: () => void,
): HTMLElement {
  const input = h("input", {
    class: "input",
    attrs: {
      id: "notify-email",
      type: "email",
      autocomplete: "email",
      maxlength: "254",
      placeholder: "you@example.com",
      required: "",
    },
  });
  const said = h("p", { class: "card-said", attrs: { role: "status" } });
  const submit = button("Email me", "lime", () => {
    form.requestSubmit();
  });
  submit.type = "submit";
  const form = h(
    "form",
    {
      class: "notify",
      attrs: { "aria-labelledby": "notify-title" },
      on: {
        submit: (event) => {
          event.preventDefault();
          const email = input.value.trim();
          submit.disabled = true;
          said.textContent = "Sending…";
          askForEmail(api, requestId, root, email)
            .then(
              (confirmed) => {
                said.textContent = confirmed
                  ? `Emails to ${email} are on already.`
                  : `Now check your email. We wrote to ${email}: open the link in it to turn these emails on.`;
                asked();
              },
              (error: unknown) => {
                said.textContent = problem(codeOf(error));
              },
            )
            .finally(() => {
              submit.disabled = false;
            });
        },
      },
    },
    h(
      "h3",
      { class: "notify-title", attrs: { id: "notify-title" } },
      "Get an email when files arrive ",
      h("span", { class: "label-note" }, "(optional)"),
    ),
    h(
      "p",
      { class: "card-text" },
      kept
        ? "The email opens your inbox in this browser only. For any other device, save the link too."
        : "This window doesn't remember your inbox, so you'll also need the link above to open it.",
    ),
    h(
      "div",
      { class: "notify-row" },
      h(
        "label",
        { class: "vh", attrs: { for: "notify-email" } },
        "Your email address",
      ),
      input,
      submit,
    ),
    said,
    h(
      "p",
      { class: "hint" },
      "Used only for this, and deleted after your link ends.",
    ),
  );
  return form;
}

function readyPage(
  api: Api,
  created: CreatedRequest,
  choice: {
    name: string;
    message: string;
    expiresIn: number;
    maxFiles: number;
    maxBytes: number;
    downloadsPerFile: number;
  },
  password: string | undefined,
  kept: boolean,
): void {
  keepUnsent(false); // files chosen on the other tab go with that page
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
  if (!created.emails) created.root.fill(0); // else it signs the owner up for them, while the page is open
  // Asks before the page is left until the inbox link, and the password if there is one, are copied:
  // the password is never shown again, and the link only where this browser remembers the inbox (D62).
  // There, asking for the emails is enough in place of the link: they lead back to this browser.
  const release = holdPage();
  const unsaved = new Set(
    password === undefined ? ["link"] : ["link", "password"],
  );
  const saved = (what: string) => {
    unsaved.delete(what);
    if (unsaved.size === 0) release();
  };

  const inboxText = h(
    "p",
    { class: "linktext", attrs: { id: "inbox-link" } },
    inboxLink,
  );
  const shareText = h(
    "p",
    { class: "linktext", attrs: { id: "share-link" } },
    shareLink,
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
  const shareButton = button(
    "Copy link to share",
    "main",
    () => void copy(shareLink, shareButton, shareText),
    icons.copy(),
  );
  const passwordParts =
    password === undefined
      ? null
      : passwordShown(password, "inbox-password", "lime", () => {
          saved("password");
        });
  // These three are of the link to share, never of the inbox link.
  const qr = qrCode(shareLink, "the link to share");
  const sheet = shareSheet(choice.name || "Send me files", shareLink);
  const email = emailLink(
    choice.name
      ? `Please send me your files: ${choice.name}`
      : "Please send me your files",
    [
      "Hello,",
      "Please use this link to send me your files:",
      shareLink,
      choice.message,
      "Open the link, choose your files, and press \u201cEncrypt and send\u201d. There is no account to make and nothing to install.",
      "Your files are encrypted before they leave your device, and only I can open them.",
      `The link works until ${endsAt(created.expiresAt)}, for up to ${plural(choice.maxFiles, "file")} and ${size(choice.maxBytes)} in all.`,
      "Thank you",
    ],
  );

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
  const step = (what: string, why: string, isPrivate = false) =>
    h(
      "li",
      isPrivate ? { class: "is-private" } : {},
      h("span", {}, h("b", {}, what), ` ${why}`),
    );

  page({
    title: "Your two links",
    side: [
      h("div", { class: "done-mark", attrs: { "aria-hidden": "true" } }),
      h("p", { class: "eyebrow is-quiet" }, "Your links"),
      h(
        "h1",
        { class: "title" },
        "Ready. Save your inbox, then share the link.",
      ),
      h("p", { class: "lede" }, summary),
    ],
    extra: [
      h(
        "ol",
        { class: "steps" },
        step(
          "Keep the first link to yourself.",
          "It is your inbox: only it opens the files.",
          true,
        ),
        step("Share the second link.", "People use it to send you files."),
      ),
    ],
    main: [
      h(
        "section",
        { class: "inbox-card", attrs: { "aria-labelledby": "inbox-title" } },
        h(
          "div",
          { class: "card-head" },
          h("span", { class: "tag" }, "1 · Keep private"),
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
          h(
            "span",
            {},
            h(
              "b",
              {},
              passwordParts
                ? "Save this link and your password now."
                : "Save this link now.",
            ),
            ` If you lose ${passwordParts ? "either" : "it"} and this browser forgets, nobody can open your files, not even us.`,
          ),
        ),
        h(
          "p",
          { class: "card-text" },
          `It opens your files on any device${passwordParts ? ", with your password" : ""}. `,
          h("b", {}, `Don't share ${passwordParts ? "them" : "it"}.`),
          ` A password manager is a good place for ${passwordParts ? "both" : "it"}. On this browser, your inbox also opens by itself.`,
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
        created.emails &&
          emailSignUp(api, created, kept, () => {
            if (kept) saved("link");
          }),
      ),
      h(
        "section",
        { class: "share", attrs: { "aria-labelledby": "share-title" } },
        h(
          "div",
          { class: "card-head" },
          h("span", { class: "tag" }, "2 · Share"),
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
        ...linkActions(shareButton, email, sheet, qr.toggle),
        qr.box,
      ),
      // A new page, so it asks first while the inbox link is not yet copied (D62).
      h(
        "p",
        { class: "more" },
        h(
          "a",
          { class: "btn-quiet", attrs: { href: "/ask" } },
          "Ask for more files",
        ),
      ),
    ],
  });
}
