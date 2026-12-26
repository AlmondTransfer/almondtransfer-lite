// Questions people ask, answered in plain words. Like "How it works", it says only what the code makes
// true (THREAT-MODEL.md, "Claims" and "Limits").
import { defaultPlan } from "@almondtransfer-lite/server/plan";
import { h, type Child } from "./dom.ts";
import { emailsOn } from "./emails.ts";
import { humanCheckOn } from "./human.ts";
import { page } from "./layout.ts";
import { securityUrl, selfHostUrl, sourceUrl } from "./product.ts";
import { longest, size } from "./words.ts";

const plan = defaultPlan;
const { share } = plan;

function question(title: string, ...answer: Child[]): HTMLElement {
  return h(
    "section",
    { class: "how faq" },
    h("h2", {}, title),
    h("p", {}, ...answer),
  );
}

export function faqPage(): void {
  page({
    title: "Frequently asked questions",
    side: [
      h("h1", { class: "title" }, "Frequently asked questions"),
      h(
        "p",
        { class: "lede" },
        "If you want the technical side, read ",
        h("a", { class: "lime-link", attrs: { href: "/how" } }, "How it works"),
        ".",
      ),
    ],
    main: [
      question(
        "Should I share files, or ask for them?",
        "If you have the files, share them. You get a link, and anyone who has it can open them. If someone else has the files, ask for them and they arrive in an inbox that only you can open. When your files are for one person only, get that person to ask you for them. Then nobody else can open them, even if the link gets out.",
      ),
      question(
        "Who can open files I share?",
        "Anyone who has the link, until it ends, so be careful who you give it to. You can also add a password and tell people what it is some other way, like over the phone.",
      ),
      question(
        "Can I delete files I shared, or copy the link again?",
        "Yes, in the browser you shared them from. Your files are listed on the first page, where you can copy the link again, see how often each file was downloaded, and delete them. People who only have the link can't delete anything. If your browser loses the list, the files stay until the link ends and are deleted then.",
      ),
      question(
        "Why ask for files, instead of having them sent?",
        "Because only you can open what arrives. Your browser makes a key and keeps it. People who have your link can lock files to that key, but they can't open them, and neither can we. The people sending don't need an account.",
      ),
      question(
        "What does post-quantum mean?",
        "Quantum computers may one day break much of the encryption used today. We protect your files with two methods at once. ML-KEM is a standard designed to resist quantum computers, and X25519 has been in use for years. Someone would have to break both to get at a file.",
      ),
      question(
        "What does end-to-end mean?",
        "Your files are encrypted before they leave your device and decrypted on the device that opens them. What we store is always encrypted.",
      ),
      question(
        "Who can open files sent to my inbox?",
        "You can, in the browser you asked from. So can anyone who has your inbox link, which is why you should keep it to yourself.",
      ),
      emailsOn &&
        question(
          "Can I get an email when files arrive?",
          "Yes. After you ask for files, type your email address and press the button in the email we send you. We'll write to you when files arrive, and you can stop the emails from any of them. The button in those emails only opens your inbox in the browser you asked from, because we never see your inbox link and can't send it to you. If you want to open your inbox on another device, email the link to yourself or save it as a file.",
        ),
      question(
        "Can I send a link by email?",
        "Yes. The email buttons open your own mail app with the message already written, and you send it yourself, so we never see the link. Your mail provider can, and anyone who can read that email can use the link in it. If that worries you, add a password and leave it out of the email.",
      ),
      question(
        "Can I add a password?",
        "Yes, for files you share and for your inbox. Turn on Password before you make the link. After that, people need both the link and the password, except in the browser where you made it. We never see the password, so we can't reset it if you forget it.",
      ),
      question(
        "What can you see?",
        `We can see how many files there are, how big they are, when they were sent and downloaded, and IP addresses${emailsOn ? ", and your email address if you asked for emails" : ""}. We can't see the files, their names or their folders. If someone reports your link, we also get the name and message you wrote with it.`,
      ),
      question(
        "How long are files kept?",
        `As long as you choose. Files you share are deleted when the link ends, after ${longest(share.expiresIn)} at most. Files in your inbox are deleted at most ${longest(plan.expiresIn)} after they arrive. You can delete files sooner yourself. We only keep them longer when we have to for the police.`,
      ),
      question(
        "What are the limits?",
        `You can share up to ${String(share.maxFiles)} files with each link, ${size(share.maxBytes)} in all, and make ${String(plan.sharesPerVisitorPerDay)} of those links a day. The link works for up to ${longest(share.expiresIn)}, and you decide how many times each file can be downloaded. When you ask for files, people can send you up to ${String(Math.max(...plan.maxFiles))} files, ${size(Math.max(...plan.maxBytes))} in all, and you can download each one up to ${String(Math.max(...plan.downloadsPerFile))} times. That link works for up to ${longest(plan.expiresIn)}.`,
      ),
      question(
        "Do I need an account?",
        "No, and you don't have to install anything. It runs in your web browser.",
      ),
      question(
        "I lost my inbox link. What now?",
        "Open this site in the browser you asked from. Your inbox is listed on the first page. If you emailed the link to yourself or saved it, search your mail or files for \u201cMy inbox link\u201d. If none of that works, we can't open the files for you. They'll be deleted when their time runs out.",
      ),
      question(
        "Can I trust the files I receive?",
        "We can't check them for you, because we can't see what's inside, and we don't know who sent them. Only open files you were expecting from someone you trust.",
      ),
      question(
        "Someone sent me a link that looks wrong.",
        "The name and message on a link were written by whoever made it, and we don't know who that is. If something looks wrong, don't open anything and don't send anything. If you think it's phishing, malware or some other abuse, please ",
        h("a", { attrs: { href: "/report" } }, "report it"),
        ".",
      ),
      humanCheckOn &&
        question(
          "Why do I sometimes need to tick a box?",
          "To keep bots out. The check comes from Cloudflare, and it runs in a separate frame when you share files, ask for them, send them or report a link. Cloudflare sees your IP address and your browser. It can't see your files, links or keys.",
        ),
      question("Is it free?", "Yes, and we don't run ads or tracking scripts."),
      question(
        "Is it open source?",
        "Yes. Anyone can read the code or run their own copy. ",
        h("a", { attrs: { href: sourceUrl } }, "See the code"),
        ".",
      ),
      question(
        "Can I host it myself?",
        "Yes. One command sets up the site and its storage on your own server. If you already have storage, such as Cloudflare R2, you can use that. ",
        h("a", { attrs: { href: selfHostUrl } }, "Instructions"),
        ".",
      ),
      question(
        "Has it been checked by security experts?",
        "Not by an outside firm yet. The encryption follows published specifications and the code is public, so anyone can check it. If you find a security problem, please ",
        h("a", { attrs: { href: securityUrl } }, "tell us privately"),
        ".",
      ),
    ],
  });
}
