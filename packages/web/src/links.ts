// The parts of a page that hands over a link (ask.ts, share.ts): its QR code, the device's share sheet,
// an email with the link in it, and the password to pass on or keep.
import { h, icons, type Child } from "./dom.ts";
import { button, copy, passwordField } from "./layout.ts";
import { qrImage } from "./qrimage.ts";

/** A QR code of `link`, drawn when asked for: its button, and the box it opens. `what` names the link. */
export function qrCode(link: string, what: string, shown?: () => void) {
  const box = h(
    "figure",
    { class: "qr", attrs: { id: "share-qr" } },
    h("figcaption", {}, `Scan with a phone's camera to open ${what}.`),
  );
  box.hidden = true;
  const toggle = button(
    "QR code",
    "quiet",
    () => {
      if (!box.querySelector("svg"))
        box.prepend(qrImage(link, `QR code of ${what}`));
      box.hidden = !box.hidden;
      toggle.setAttribute("aria-expanded", String(!box.hidden));
      const label = toggle.firstChild;
      if (label) label.textContent = box.hidden ? "QR code" : "Hide QR code";
      if (!box.hidden) shown?.();
    },
    icons.qr(),
    "qr-btn",
  );
  toggle.setAttribute("aria-controls", "share-qr");
  toggle.setAttribute("aria-expanded", "false");
  return { toggle, box };
}

/** The phone's or browser's own share sheet, where there is one. */
export const shareSheet = (title: string, url: string, shared?: () => void) =>
  typeof navigator.share === "function"
    ? button(
        "Share",
        "quiet",
        () => {
          navigator.share({ title, url }).then(shared, () => undefined);
        },
        icons.share(),
        "share-btn",
      )
    : null;

/** Opens the person's own mail program with the email written: we send nothing, and never see the link.
 * In a new tab, so that mail on the web does not take this page's place. Such an email is plain text. */
export const emailLink = (
  subject: string,
  body: readonly (string | false)[],
  opened?: () => void,
) =>
  h(
    "a",
    {
      class: "btn-quiet email-btn",
      attrs: {
        href: `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(
          body
            .filter((part) => part !== false && part !== "")
            .join("\n\n")
            .replace(/\r?\n/g, "\r\n"),
        )}`,
        target: "_blank",
        rel: "noopener noreferrer",
      },
      on: { click: () => opened?.() },
    },
    "Email the link",
    icons.mail(),
  );

/** What to do with a link: buttons, and what the email one does. */
export const linkActions = (...buttons: Child[]) => [
  h("div", { class: "card-actions" }, ...buttons),
  h(
    "p",
    { class: "hint" },
    "Email opens your own mail app, with the message already written.",
  ),
];

/** The password chosen, hidden until asked for, and a button that copies it. */
export function passwordShown(
  password: string,
  id: string,
  kind: "lime" | "quiet",
  copied: () => void,
) {
  const input = h("input", {
    class: "input pw-shown",
    attrs: {
      id,
      type: "password",
      readonly: "",
      "aria-label": "Your password",
    },
  });
  input.value = password;
  const copyButton = button(
    "Copy password",
    kind,
    () => {
      void copy(password, copyButton).then((done) => {
        if (done) copied();
      });
    },
    icons.copy(),
  );
  return {
    field: h(
      "div",
      { class: "pw-ready" },
      h("label", { class: "label", attrs: { for: id } }, "Your password"),
      passwordField(input, false),
    ),
    copyButton,
  };
}
