// The parts of a page that hands over a link (ask.ts, share.ts): its QR code, the device's share sheet,
// an email or a file with the link in it, and the password to pass on or keep.
import { h, icons } from "./dom.ts";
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

type Paragraphs = readonly (string | false)[];

/** Plain text with the line ends that emails need, and that every text editor reads. */
const plainText = (paragraphs: Paragraphs) =>
  paragraphs
    .filter((part) => part !== false && part !== "")
    .join("\n\n")
    .replace(/\r?\n/g, "\r\n");

/** An email as a mailto address. Such an email is plain text. */
export function mailto(to: string, subject: string, body: Paragraphs): string {
  const address = to.split("@").map(encodeURIComponent).join("@");
  return `mailto:${address}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(plainText(body))}`;
}

/** Saves a small text file, made on this page: nothing is sent. */
export const saveFile = (
  label: string,
  name: string,
  text: Paragraphs,
  saved: () => void,
) =>
  button(
    label,
    "lime",
    () => {
      // The mark at the start tells every text editor that this is UTF-8: dates can be in any language.
      const file = new Blob(["\ufeff", plainText(text)], {
        type: "text/plain",
      });
      const url = URL.createObjectURL(file);
      h("a", { attrs: { href: url, download: name } }).click();
      setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 60_000); // Safari reads it only after its question to the person
      saved();
    },
    icons.download(),
  );

/** Opens the person's own mail program with the email written: we send nothing, and never see the link.
 * In a new tab, so that mail on the web does not take this page's place. */
export const emailLink = (
  label: string,
  kind: "quiet" | "lime",
  href: string,
  opened?: () => void,
) =>
  h(
    "a",
    {
      class: `btn-${kind} email-btn`,
      attrs: { href, target: "_blank", rel: "noopener noreferrer" },
      on: { click: () => opened?.() },
    },
    label,
    icons.mail(),
  );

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
