// "How it works": the technical detail, kept off the main screens (PRODUCT.md). It says only what the
// code makes true (THREAT-MODEL.md, "Claims" and "Limits").
import { defaultPlan } from "@almondtransfer-lite/server/plan";
import { h } from "./dom.ts";
import { humanCheckOn } from "./human.ts";
import { page } from "./layout.ts";
import { size, timeLeft } from "./words.ts";

const plan = defaultPlan;
/** Set by the build: "1" on an instance whose pages, check page and bucket take post-quantum key exchange
 * in TLS, as on Cloudflare (scripts/deploy.ts; checked by tests/deployed/tls.spec.ts; D61). */
declare const POST_QUANTUM_TLS: string;
const postQuantumTls =
  typeof POST_QUANTUM_TLS === "string" && POST_QUANTUM_TLS === "1";

function section(
  title: string,
  ...paragraphs: (string | false)[]
): HTMLElement {
  return h(
    "section",
    { class: "how" },
    h("h2", {}, title),
    ...paragraphs.map((text) => text && h("p", {}, text)),
  );
}

export function howPage(): void {
  const longest = timeLeft(Math.max(...plan.expiresIn) * 1000);
  page({
    title: "How it works",
    side: [
      h("h1", { class: "title" }, "How it works"),
      h(
        "p",
        { class: "lede" },
        "Files are encrypted on the sender's device and opened only on yours. Here is what that means, and what it doesn't.",
      ),
    ],
    main: [
      section(
        "What happens",
        "When you ask for files, your browser makes a key that only you hold. The link to share lets people lock files to that key. Your inbox link holds the key itself, after the # sign, which browsers do not send to any server.",
        "Each sender's browser encrypts every file, with its name and folder, before it is sent. We store only encrypted data, and we can't open your files.",
        "Your browser decrypts the files as you download them.",
        "If you add a password, your key is made from the inbox link and the password together (Argon2id, then HKDF). The password never leaves your browser, and we can't tell that you used one.",
      ),
      section(
        "The encryption",
        "End-to-end encrypted. Post-quantum: ML-KEM-768 with X25519 (hybrid), so a break of either one alone does not expose a file.",
        "Files use the open age format (age-encryption.org/v1).",
        postQuantumTls &&
          "Connections to this site and its storage also use post-quantum key exchange when your browser supports it.",
      ),
      section(
        "What we can see",
        "File sizes, how many files there are, when they were sent, and IP addresses.",
        "We count requests, files, bytes and downloads each day, to run the service and stop abuse. Those counts hold no IP address, file name or content.",
        "To limit how many requests one connection makes in a day, we keep a coded form of its IP address until the day ends, then delete it.",
        "If someone reports a request, we see what they wrote, and the request's name and message, which their browser reads from the link.",
        humanCheckOn &&
          "When you ask for files, send them or report a link, a check from Cloudflare, in a separate frame, makes sure you're a person. Cloudflare sees your IP address and details of your browser. The check can't see your files, your links or your keys.",
        `We keep these details for ${String(plan.keepRowsDays)} days after a request ends, and reports for ${String(plan.keepReportsDays)} days. A copy of each report also goes to the people who run this site, who keep it as long as they need to deal with the abuse.`,
      ),
      section(
        "Limits",
        `A link to share works for at most ${longest}. Files are deleted at most ${longest} after they arrive, or sooner if you delete them, and leave our storage within minutes. Each request takes at most ${String(Math.max(...plan.maxFiles))} files and ${size(Math.max(...plan.maxBytes))} in all.`,
        "Anyone with the link to share can send you files, and you can't tell which of them sent what.",
      ),
      section(
        "What it can't protect against",
        "Anyone who has your inbox link can open your files. Keep it private.",
        "With a password, they also need the password. They can still try passwords on their own computer, so use a long one, or the one suggested.",
        "Like every website that encrypts in the browser, this one relies on the code it sends you. A compromised website could send altered code.",
        "This browser remembers your inboxes so they open by themselves. Private windows forget them when closed, so keep your inbox link.",
      ),
    ],
  });
}
