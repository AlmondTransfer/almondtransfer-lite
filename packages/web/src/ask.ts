// Screen 1 (PRODUCT.md): ask for files, then the two links.
import {
  createRequest,
  privateLink,
  requestLink,
  type Api,
  type CreatedRequest,
} from "@almondtransfer-lite/client";
import {
  PASSWORD_MIN,
  SUGGESTED_MAX,
  passwordBits,
  passwordLength,
  suggestPassword,
  toBase64url,
  type PasswordSet,
} from "@almondtransfer-lite/crypto";
import { defaultPlan } from "@almondtransfer-lite/server/plan";
import { h, fill, icons } from "./dom.ts";
import { armHumanCheck, humanToken } from "./human.ts";
import { button, copy, page, passwordField, pqMark, status } from "./layout.ts";
import { holdPage } from "./leave.ts";
import { sourceUrl } from "./product.ts";
import { qrImage } from "./qrimage.ts";
import { encodeSecret, saveInbox, savedInboxes } from "./store.ts";
import { plural, problem, size, timeLeft } from "./words.ts";

const plan = defaultPlan;
const HOUR = 3600;

const duration = (seconds: number) =>
  seconds < HOUR ? `${String(seconds / 60)} min` : timeLeft(seconds * 1000);

/** What is chosen at first (D64). A plan without one of these starts at its largest. */
const PREFERRED = {
  expiresIn: 24 * HOUR,
  maxBytes: 1024 ** 3,
  maxFiles: 25,
  downloadsPerFile: 3,
} as const;
const first = (name: keyof typeof PREFERRED, values: readonly number[]) =>
  values.includes(PREFERRED[name]) ? PREFERRED[name] : Math.max(...values);

/** A row of choices, the preferred one chosen. */
function choices(
  name: keyof typeof PREFERRED,
  legend: string,
  values: readonly number[],
  label: (value: number) => string,
  hint?: HTMLElement,
): HTMLFieldSetElement {
  const chosenFirst = first(name, values);
  return h(
    "fieldset",
    {},
    h("legend", { class: "label" }, legend),
    h(
      "div",
      { class: "seg" },
      ...values.flatMap((value) => {
        const id = `${name}-${String(value)}`;
        const input = h("input", {
          attrs: { type: "radio", name, id, value: String(value) },
        });
        input.checked = value === chosenFirst;
        return [input, h("label", { attrs: { for: id } }, label(value))];
      }),
    ),
    hint,
  );
}

const chosen = (form: HTMLFormElement, name: string) =>
  Number(new FormData(form).get(name));

const SUGGESTED = 20;
const KINDS: readonly [PasswordSet, string][] = [
  ["upper", "A–Z"],
  ["lower", "a–z"],
  ["digits", "2–9"],
  ["symbols", "!#$"],
];

/** In plain words, how hard a suggested password is to guess, from the bits its choices give. */
function strength(bits: number): [string, boolean] {
  if (bits >= 100) return ["Very strong.", true];
  if (bits >= 80) return ["Strong.", true];
  if (bits >= 64) return ["Fair.", true];
  return ["Weak.", false];
}

/**
 * The optional password (FORMAT.md section 1a): off until switched on, then a suggested one, which the
 * requester may change or type over. `value` gives the password, none, or null when it is too short.
 */
function passwordSection() {
  const on = h("input", {
    class: "switch",
    attrs: { type: "checkbox", id: "password-on", role: "switch" },
  });
  const input = h("input", {
    class: "input",
    attrs: { id: "password", type: "text", "aria-label": "Password" },
  });
  const field = passwordField(input, true);
  const copyButton = button(
    "Copy",
    "quiet",
    () => void copy(input.value, copyButton),
    icons.copy(),
    "pw-copy",
  );
  const meter = h("i");
  const meterBox = h("span", { class: "meter" }, meter);
  const words = h("span");
  const said = h(
    "div",
    { class: "pw-strength", attrs: { "aria-live": "polite" } },
    meterBox,
    words,
  );
  const length = h("input", {
    attrs: {
      id: "password-length",
      type: "range",
      min: String(PASSWORD_MIN),
      max: String(SUGGESTED_MAX),
      value: String(SUGGESTED),
    },
  });
  const lengthShown = h(
    "output",
    { attrs: { for: "password-length" } },
    String(SUGGESTED),
  );
  const kinds = KINDS.map(([kind, label]) => {
    const box = h("input", {
      attrs: { type: "checkbox", id: `password-${kind}`, value: kind },
    });
    box.checked = true;
    return [box, h("label", { attrs: { for: box.id } }, label)] as const;
  });
  const sets = () =>
    kinds
      .filter(([box]) => box.checked)
      .map(([box]) => box.value as PasswordSet);
  let suggested = "";

  const tell = () => {
    const value = input.value;
    const typed = value !== suggested;
    meterBox.hidden = typed;
    if (!typed) {
      const bits = passwordBits(value.length, sets());
      const [word, good] = strength(bits);
      said.classList.toggle("weak", !good);
      meter.style.width = `${String(Math.min(100, (100 * bits) / 128))}%`;
      fill(
        words,
        h("b", {}, word),
        ` ${String(value.length)} characters, chosen at random.`,
      );
      return;
    }
    const count = passwordLength(value);
    said.classList.toggle("weak", count < PASSWORD_MIN);
    fill(
      words,
      ...(count < PASSWORD_MIN
        ? [
            h("b", {}, "Too short:"),
            ` ${String(count)} of at least ${String(PASSWORD_MIN)} characters.`,
          ]
        : [
            h("b", {}, "Long enough."),
            " A suggested password is harder to guess.",
          ]),
    );
  };
  const suggest = () => {
    suggested = suggestPassword(Number(length.value), sets());
    input.value = suggested;
    tell();
  };

  const body = h(
    "div",
    { class: "pw-body" },
    h(
      "p",
      { class: "hint" },
      "Your inbox will open only with your inbox link and this password.",
    ),
    h("div", { class: "pw-row" }, field, copyButton),
    said,
    h(
      "div",
      { class: "pw-gen" },
      h("p", { class: "label" }, "Suggest one"),
      h(
        "div",
        { class: "pw-len" },
        h("label", { class: "label", attrs: { for: length.id } }, "Length"),
        length,
        lengthShown,
      ),
      h(
        "div",
        {
          class: "seg chips",
          attrs: { role: "group", "aria-label": "Characters to use" },
        },
        ...kinds.flat(),
      ),
      button("Suggest a password", "quiet", suggest, undefined, "pw-new"),
    ),
    h(
      "p",
      { class: "pw-warn" },
      "Nobody can reset it, not even us. Save it now, with your inbox link.",
    ),
  );
  body.hidden = true;

  on.addEventListener("change", () => {
    body.hidden = !on.checked;
    if (on.checked && input.value === "") suggest();
  });
  input.addEventListener("input", tell);
  length.addEventListener("input", () => {
    lengthShown.textContent = length.value;
    suggest();
  });
  for (const [box] of kinds)
    box.addEventListener("change", () => {
      if (sets().length === 0) box.checked = true; // at least one kind
      suggest();
    });

  const section = h(
    "div",
    { class: "pw" },
    h(
      "div",
      { class: "switch-row" },
      h(
        "label",
        { class: "label", attrs: { for: on.id } },
        "Password ",
        h("span", { class: "label-note" }, "(optional)"),
      ),
      on,
    ),
    body,
  );
  return {
    section,
    /** The password; undefined for none; null, focused and said, when too short. */
    value(): string | undefined | null {
      if (!on.checked) return undefined;
      if (passwordLength(input.value) >= PASSWORD_MIN) return input.value;
      tell();
      input.focus();
      return null;
    },
  };
}

export function askPage(api: Api): void {
  armHumanCheck();
  const keepHint = h("p", { class: "hint" });
  const showKeep = (seconds: number) => {
    keepHint.textContent = `Files are kept for ${timeLeft(seconds * 1000)} after they arrive.`;
  };
  showKeep(first("expiresIn", plan.expiresIn));
  const nameInput = h("input", {
    class: "input",
    attrs: {
      id: "name",
      type: "text",
      maxlength: "60",
      placeholder: "Q4 receipts",
    },
  });
  const messageInput = h("textarea", {
    class: "input",
    attrs: {
      id: "message",
      rows: "2",
      maxlength: "500",
      placeholder: "Please send your 2025 tax documents.",
    },
  });
  const said = status();
  const password = passwordSection();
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
    h(
      "section",
      { class: "options", attrs: { "aria-labelledby": "options-title" } },
      h(
        "h2",
        { class: "options-head", attrs: { id: "options-title" } },
        "Options",
      ),
      h(
        "div",
        { class: "options-body" },
        h(
          "div",
          {},
          h(
            "label",
            { class: "label", attrs: { for: "name" } },
            "Name ",
            h("span", { class: "label-note" }, "(optional)"),
          ),
          nameInput,
        ),
        h(
          "div",
          {},
          h(
            "label",
            { class: "label", attrs: { for: "message" } },
            "Message ",
            h("span", { class: "label-note" }, "(optional)"),
          ),
          messageInput,
        ),
        password.section,
        h(
          "div",
          { class: "choices" },
          choices(
            "expiresIn",
            "Link works for",
            plan.expiresIn,
            duration,
            keepHint,
          ),
          choices(
            "maxFiles",
            "Files allowed",
            plan.maxFiles,
            String,
            h("p", { class: "hint" }, "Each file in a folder counts."),
          ),
          choices("maxBytes", "Total size limit", plan.maxBytes, size),
          choices(
            "downloadsPerFile",
            "Downloads allowed",
            plan.downloadsPerFile,
            String,
          ),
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
    const name = nameInput.value.trim();
    const choice = {
      name,
      message: messageInput.value.trim(),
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
      name,
      createdAt: Date.now(),
      expiresAt: created.expiresAt,
      keepFor: choice.expiresIn * 1000,
      maxFiles: choice.maxFiles,
      maxBytes: choice.maxBytes,
    });
    created.root.fill(0);
    readyPage(created, name, choice, chosenPassword);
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

export const codeOf = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : "unknown";

function readyPage(
  created: CreatedRequest,
  name: string,
  choice: {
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
  // The password, hidden until asked for.
  const passwordBox =
    password === undefined
      ? null
      : h("input", {
          class: "input pw-shown",
          attrs: {
            id: "inbox-password",
            type: "password",
            readonly: "",
            "aria-label": "Your password",
          },
        });
  if (passwordBox && password !== undefined) passwordBox.value = password;
  const passwordButton =
    password === undefined
      ? null
      : button(
          "Copy password",
          "lime",
          () => {
            void copy(password, passwordButton ?? inboxButton).then(
              (copied) => {
                if (copied) saved("password");
              },
            );
          },
          icons.copy(),
        );
  // A QR code of the link to share, drawn when asked for. Never of the inbox link.
  const qrBox = h(
    "figure",
    { class: "qr", attrs: { id: "share-qr" } },
    h(
      "figcaption",
      {},
      "Scan with a phone's camera to open the link to share.",
    ),
  );
  qrBox.hidden = true;
  const qrButton = button(
    "QR code",
    "quiet",
    () => {
      if (!qrBox.querySelector("svg"))
        qrBox.prepend(qrImage(shareLink, "QR code of the link to share"));
      qrBox.hidden = !qrBox.hidden;
      qrButton.setAttribute("aria-expanded", String(!qrBox.hidden));
      const label = qrButton.firstChild;
      if (label) label.textContent = qrBox.hidden ? "QR code" : "Hide QR code";
    },
    icons.qr(),
    "qr-btn",
  );
  qrButton.setAttribute("aria-controls", "share-qr");
  qrButton.setAttribute("aria-expanded", "false");
  // The phone's or browser's own share sheet, where there is one. It shares the request link only.
  const shareSheet =
    typeof navigator.share === "function"
      ? button(
          "Share",
          "quiet",
          () => {
            navigator
              .share({ title: name || "Send me files", url: shareLink })
              .catch(() => undefined);
          },
          icons.share(),
          "share-btn",
        )
      : null;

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
      h("div", { class: "card-actions" }, shareButton, shareSheet, qrButton),
      qrBox,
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
        passwordBox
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
      passwordBox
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
      passwordBox &&
        h(
          "div",
          { class: "pw-ready" },
          h(
            "label",
            { class: "label", attrs: { for: passwordBox.id } },
            "Your password",
          ),
          passwordField(passwordBox, false),
        ),
      h(
        "div",
        { class: "card-actions" },
        inboxButton,
        passwordButton,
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
