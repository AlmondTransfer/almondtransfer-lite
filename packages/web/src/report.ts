// "Report abuse" (D41): a link used for phishing, malware, copyright infringement or other abuse. What
// is sent: the request's id, what the reporter wrote, and the request's name and message as this
// browser read them. Never a key.
import {
  openRequest,
  reportRequest,
  type Api,
  type Report,
} from "@almondtransfer-lite/client";
import { h, fill, icons } from "./dom.ts";
import { armHumanCheck, humanToken } from "./human.ts";
import { button, page, status } from "./layout.ts";
import { fit, readReportedLink } from "./reporting.ts";
import { rememberedLinkKey } from "./store.ts";
import { codeOf, problem } from "./words.ts";

const REASONS: readonly (readonly [Report["reason"], string])[] = [
  ["phishing", "Phishing or a scam"],
  ["malware", "Malware"],
  ["copyright", "Copyright"],
  ["other", "Something else"],
];

/** The server refuses a report that says less (D50). */
const DETAILS_MIN = 15;

const isReason = (value: unknown): value is Report["reason"] =>
  REASONS.some(([reason]) => reason === value);

function field(id: string, label: string, note: string, input: Element) {
  return h(
    "div",
    {},
    h(
      "label",
      { class: "label", attrs: { for: id } },
      label,
      note && h("span", { class: "label-note" }, ` ${note}`),
    ),
    input,
  );
}

/** `from` is what the page of the link reported gave: a request's id, or "s/" and a share's. */
export function reportPage(api: Api, from: string): void {
  armHumanCheck();
  const linkInput = h("input", {
    class: "input",
    attrs: {
      id: "report-link",
      type: "text",
      autocomplete: "off",
      spellcheck: "false",
      placeholder: `${location.origin}/s/…`,
    },
  });
  const [, share, id] = /^(s\/)?([A-Za-z0-9_-]{22})$/.exec(from) ?? [];
  if (id) {
    const key = rememberedLinkKey(id);
    linkInput.value = `${location.origin}/${share ?? "r/"}${id}${key ? `#${key}` : ""}`;
  }
  const details = h("textarea", {
    class: "input",
    attrs: {
      id: "report-details",
      rows: "4",
      maxlength: "1000",
      "aria-required": "true",
    },
  });
  const email = h("input", {
    class: "input",
    attrs: {
      id: "report-email",
      type: "email",
      maxlength: "254",
      autocomplete: "email",
    },
  });
  const said = status();
  const submit = button(
    "Send report",
    "main",
    () => {
      form.requestSubmit();
    },
    icons.arrow(),
    "btn-block report-send",
  );
  submit.type = "submit";
  const form = h(
    "form",
    {
      class: "report",
      on: {
        submit: (event) => {
          event.preventDefault();
          void send();
        },
      },
    },
    field("report-link", "The link", "", linkInput),
    h(
      "fieldset",
      {},
      h("legend", { class: "label" }, "What's wrong"),
      h(
        "div",
        { class: "reasons" },
        ...REASONS.map(([value, label]) =>
          h(
            "label",
            { class: "reason" },
            h("input", {
              attrs: { type: "radio", name: "reason", value },
            }),
            h("span", {}, label),
          ),
        ),
      ),
    ),
    field(
      "report-details",
      "What happened",
      `(at least ${String(DETAILS_MIN)} characters)`,
      details,
    ),
    field("report-email", "Your email", "(optional, for a reply)", email),
    h(
      "p",
      { class: "note" },
      "We also see the name and message that came with the link, which your browser reads from it. We can't see any files.",
    ),
    submit,
    said,
  );

  async function send() {
    const link = readReportedLink(linkInput.value, location.origin);
    if ("error" in link) {
      said.textContent = link.error;
      return;
    }
    const reason = new FormData(form).get("reason");
    if (!isReason(reason)) {
      said.textContent = "Choose what's wrong.";
      return;
    }
    if (Array.from(details.value.trim()).length < DETAILS_MIN) {
      said.textContent = `Tell us what happened, in at least ${String(DETAILS_MIN)} characters.`;
      details.focus();
      return;
    }
    submit.disabled = true;
    said.textContent = "Sending…";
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
    said.textContent = "Sending…";
    let name = "";
    let message = "";
    if (link.key) {
      try {
        const opened = await openRequest(api, link.id, link.key);
        ({ name, message } = opened.note);
      } catch {
        // Ended, deleted, or a damaged link: the report goes without them.
      } finally {
        link.key.fill(0);
      }
    }
    try {
      await reportRequest(
        api,
        link.id,
        {
          reason,
          details: fit(details.value.trim(), 4000),
          email: email.value.trim(),
          name: fit(name, 400),
          message: fit(message, 4000),
        },
        check,
      );
    } catch (error) {
      submit.disabled = false;
      said.textContent = problem(codeOf(error));
      return;
    }
    fill(
      main,
      h("p", { class: "sent-text" }, "Thank you. Your report was sent."),
      h(
        "p",
        { class: "note" },
        h("a", { attrs: { href: "/" } }, "Back to the start"),
      ),
    );
  }

  const main = page({
    title: "Report abuse",
    side: [
      h("h1", { class: "title" }, "Report abuse"),
      h(
        "p",
        { class: "lede" },
        "Tell us about a link used for phishing, malware, copyright infringement or other abuse.",
      ),
    ],
    main: [form],
  });
}
