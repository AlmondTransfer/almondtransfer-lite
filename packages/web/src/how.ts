// "How it works": the technical detail, kept off the main screens (PRODUCT.md). It says only what the
// code makes true (THREAT-MODEL.md, "Claims" and "Limits").
import { defaultPlan } from "@almondtransfer-lite/server/plan";
import { h } from "./dom.ts";
import { emailsOn } from "./emails.ts";
import { humanCheckOn } from "./human.ts";
import { page } from "./layout.ts";
import { size, timeLeft } from "./words.ts";

const plan = defaultPlan;
const { share } = plan;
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
        "Files are encrypted on the device they leave, and opened only with a link we never see. Here is what that means, and what it doesn't.",
      ),
    ],
    main: [
      section(
        "When you share files",
        "Your browser makes a key, encrypts every file with it, with its name and folder, and uploads only encrypted data. The link holds the key after the # sign, which browsers do not send to any server. We can't open your files.",
        "Whoever has the link can open the files: their browser decrypts them as they download. The link can't add, change or delete anything. That takes a second key, which only your browser keeps and which is never in the link.",
        "If you add a password, the key is made from the link and the password together (Argon2id, then HKDF). The password never leaves the browser it is typed in, and we can't tell that you used one. Give it to people separately from the link.",
      ),
      section(
        "When you ask for files",
        "When you ask for files, your browser makes a key that only you hold. The link to share lets people lock files to that key. Your inbox link holds the key itself, after the # sign, which browsers do not send to any server.",
        "Each sender's browser encrypts every file, with its name and folder, before it is sent. We store only encrypted data, and we can't open your files.",
        "Your browser decrypts the files as you download them.",
        "A password works the same way: your key is made from the inbox link and the password together.",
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
        "File sizes, how many files there are, when they were sent and downloaded, and IP addresses.",
        "We count links made, files, bytes and downloads each day, to run the service and stop abuse. Those counts hold no IP address, file name or content.",
        "To limit how many links one connection makes in a day, we keep a coded form of its IP address until the day ends, then delete it.",
        emailsOn &&
          "If you ask for an email when files arrive, we see your address, and keep it until a day after your link ends at the latest. The email says how many files came, never their names, and it can't hold the link that opens them, because we don't have it.",
        "If someone reports a link, we see what they wrote, and the name and message that came with the link, which their browser reads from it.",
        humanCheckOn &&
          "When you share files, ask for them, send them or report a link, a check from Cloudflare, in a separate frame, makes sure you're a person. Cloudflare sees your IP address and details of your browser. The check can't see your files, your links or your keys.",
        `We keep these details for ${String(plan.keepRowsDays)} days after a link ends, and reports for ${String(plan.keepReportsDays)} days. A copy of each report also goes to the people who run this site, who keep it as long as they need to deal with the abuse.`,
      ),
      section(
        "Limits",
        `Every link works for at most ${longest}. Files you share are deleted when their link ends, and files sent to your inbox at most ${longest} after they arrive, or sooner if you delete them. They leave our storage within minutes.`,
        "We may take a link down, and delete its files sooner, if it is used to break the law or our rules. The one time files are kept longer, still encrypted, is when we must keep them for the police.",
        `Each link you share holds at most ${String(share.maxFiles)} files and ${size(share.maxBytes)} in all. Each request takes at most ${String(Math.max(...plan.maxFiles))} files and ${size(Math.max(...plan.maxBytes))} in all.`,
        "When you ask, anyone with the link to share can send you files, and you can't tell which of them sent what.",
      ),
      section(
        "What it can't protect against",
        "Anyone who has a link to files you shared can open them, and can pass it on.",
        "Anyone who has your inbox link can open your files. Keep it private.",
        "With a password, they also need the password. They can still try passwords on their own computer, so use a long one, or the one suggested.",
        "Like every website that encrypts in the browser, this one relies on the code it sends you. A compromised website could send altered code.",
        "This browser remembers your inboxes and the files you shared, so you can open or delete them without a link. Private windows forget them when closed, so keep your inbox link.",
      ),
    ],
  });
}
