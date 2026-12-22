// The optional password (D53): choosing one when asking or sharing, and entering it to open the files.
import {
  PASSWORD_MIN,
  SUGGESTED_MAX,
  passwordBits,
  passwordLength,
  suggestPassword,
  type PasswordSet,
} from "@almondtransfer-lite/crypto";
import { h, fill, icons } from "./dom.ts";
import { button, copy, page, passwordField } from "./layout.ts";
import { codeOf, problem } from "./words.ts";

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
 * person may change or type over. `value` gives the password, none, or null when it is too short. `opens`
 * says what it is needed for, and `save` what to do with it.
 */
export function passwordSection(opens: string, save: string) {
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
    h("p", { class: "hint" }, opens),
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
    h("p", { class: "pw-warn" }, `Nobody can reset it, not even us. ${save}`),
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

/** Asks for a password until `open` takes it, and gives what `open` made with it; or nothing, if `gone`
 * says that a failure means there is nothing left to open. */
export function askForPassword<T>(
  words: {
    id: string;
    title: string;
    eyebrow: string;
    about: string;
    button: string;
  },
  open: (password: string) => Promise<T>,
  gone: (code: string) => boolean,
): Promise<T | undefined> {
  return new Promise((resolve) => {
    const input = h("input", {
      class: "input",
      attrs: { id: words.id, type: "password" },
    });
    const said = h("p", { class: "note", attrs: { role: "status" } });
    const submit = button(
      words.button,
      "main",
      () => {
        form.requestSubmit();
      },
      icons.arrow(),
      "btn-block",
    );
    submit.type = "submit";
    const tryIt = async () => {
      if (input.value === "") {
        said.className = "pw-warn";
        said.textContent = "Enter the password.";
        input.focus();
        return;
      }
      submit.disabled = true;
      said.className = "note";
      said.textContent = "Opening…";
      try {
        resolve(await open(input.value));
      } catch (error) {
        const code = codeOf(error);
        if (gone(code)) {
          resolve(undefined);
          return;
        }
        submit.disabled = false;
        said.className = "pw-warn";
        said.textContent =
          code === "forbidden"
            ? "That password isn't right. Check it and try again."
            : problem(code);
        input.select();
      }
    };
    const form = h(
      "form",
      {
        class: "pw",
        on: {
          submit: (event) => {
            event.preventDefault();
            void tryIt();
          },
        },
      },
      h("p", { class: "sent-text" }, words.about),
      h(
        "div",
        {},
        h("label", { class: "label", attrs: { for: input.id } }, "Password"),
        passwordField(input, false),
      ),
      submit,
      said,
      h("p", { class: "note" }, "Nobody can reset it, not even us."),
    );
    page({
      title: words.title,
      side: [
        h("p", { class: "eyebrow" }, words.eyebrow),
        h("h1", { class: "title" }, words.title),
      ],
      main: [form],
    });
    input.focus();
  });
}
