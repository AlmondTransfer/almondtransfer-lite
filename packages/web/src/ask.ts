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
  mailto,
  passwordShown,
  qrCode,
  saveFile,
  shareSheet,
} from "./links.ts";
import { safeName } from "./names.ts";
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
  asked: () => void,
  typed: (address: string) => void,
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
    on: {
      input: () => {
        typed(input.validity.valid ? input.value.trim() : "");
      },
    },
  });
  const said = h("p", { class: "card-said", attrs: { role: "status" } });
  const submit = button("Confirm email", "lime", () => {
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
                  ? `You're all set. We'll email ${email} when files arrive.`
                  : `We sent an email to ${email}. Press the button in it to confirm.`;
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
      "This only tells you when someone sends a file. You still have to save your inbox link, or email it to yourself.",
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
  // There, asking for the emails, or emailing the link to oneself or saving it as a file, is enough in
  // place of copying it: whether the email was sent, or the file kept, a page cannot know.
  const release = holdPage();
  const unsaved = new Set(
    password === undefined ? ["link"] : ["link", "password"],
  );
  const saved = (what: string) => {
    unsaved.delete(what);
    if (unsaved.size === 0) release();
  };
  const keptElsewhere = () => {
    if (kept) saved("link");
  };
  const titled = (subject: string) =>
    choice.name ? `${subject}: ${choice.name}` : subject;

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
    "Email the link",
    "quiet",
    mailto(
      "",
      choice.name
        ? `Files I need from you: ${choice.name}`
        : "Can you send me some files?",
      [
        "Hi,",
        "Can you send me your files? Open this link and add them there:",
        shareLink,
        choice.message,
        "You don't need an account, and the files are encrypted so that only I can open them.",
        `The link stops working on ${endsAt(created.expiresAt)}.`,
        "Thanks!",
      ],
    ),
  );
  // The inbox link, from the owner to themselves: the one way it can be in their mail, as we never have it
  // (L2, D77). With their address, once they have typed it below.
  const forMyself = (place: "email" | "file") => [
    "This link opens your inbox on any device:",
    inboxLink,
    password === undefined
      ? "Keep it private."
      : `Keep it private. It also needs your password, which is not in this ${place}.`,
    `Files can arrive until ${endsAt(created.expiresAt)}. Each one is deleted ${timeLeft(choice.expiresIn * 1000)} after it arrives.`,
  ];
  const toMyself = (address: string) =>
    mailto(address, titled("My inbox link"), forMyself("email"));
  const emailMyself = emailLink(
    "Email it to myself",
    "lime",
    toMyself(""),
    keptElsewhere,
  );
  const asFile = saveFile(
    "Save as file",
    `${safeName(choice.name ? `My inbox link - ${choice.name}` : "My inbox link")}.txt`,
    forMyself("file"),
    keptElsewhere,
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
        "Save your inbox link, then share the other one.",
      ),
      h("p", { class: "lede" }, summary),
    ],
    extra: [
      h(
        "ol",
        { class: "steps" },
        step("Save the first link.", "It opens your inbox.", true),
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
            ` Don't share ${passwordParts ? "them" : "it"}. If you lose ${passwordParts ? "either" : "it"}, we can't get it back.`,
          ),
        ),
        inboxText,
        passwordParts?.field,
        h(
          "div",
          { class: "card-actions" },
          inboxButton,
          emailMyself,
          asFile,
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
          emailSignUp(api, created, keptElsewhere, (address) => {
            emailMyself.href = toMyself(address);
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
          "People use it to send you files. They can't open anything.",
        ),
        shareText,
        h(
          "div",
          { class: "card-actions" },
          shareButton,
          email,
          sheet,
          qr.toggle,
        ),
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
