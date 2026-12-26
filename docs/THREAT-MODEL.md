# Threat model

## Assets

1. File contents and file names.
2. The requester's private key.
3. The fact that a given person sent files to a given requester. **Only partly protected — see Limits.**
4. The service itself: abuse, cost and reputation.

## Adversaries

| adversary | can | must not be able to |
|---|---|---|
| Our server, or someone who breaches it | read the database; see sizes, counts, timing, IP addresses; serve altered JavaScript | read contents or names from stored data; find any private key or private-link secret in it; add a file the requester accepts |
| Storage provider | read ciphertext objects | read contents or names |
| Network observer | see TLS metadata | read anything; tamper undetected |
| Holder of the request link | send files; see the request's name and message | list, download or delete files; make the requester's browser lose its key, with an inbox link of their own making |
| Holder of the private link | everything the requester can do | — this is the requester by definition |
| Holder of a share link (D71) | open the files, with the password if there is one; read the share's name and message; pass the link on | add, replace or delete files; make the link last longer |
| Another script on the origin | read keys in browser storage | exist at all (L5) |
| Quantum adversary, later, with recorded traffic or stolen ciphertext | break X25519 | recover file keys, because of the ML-KEM-768 half |
| Abuser | create requests for phishing, malware or illegal content | use the service at scale without hitting limits; serve content to the public |

## Claims — each needs a test that tries to break it

| # | claim | test shape |
|---|---|---|
| C1 | Stored data (database rows and bucket objects) contains no plaintext content, name or key | Send a file with a known marker in its content and name; scan every row and object byte for the marker. Seen failing once with encryption disabled |
| C2 | A modified, reordered, truncated or spliced ciphertext fails to decrypt | The CRYPTO.md attack tests |
| C3 | The request link cannot list, download or delete | Call each endpoint with everything the request link reveals; expect refusal. Paired positive: the private link succeeds |
| C4 | An uploader detects a substituted public key | The server returns a different key; the send page refuses before encrypting anything |
| C5 | Limits hold server-side | Call the API directly, bypassing the UI, over each limit and with choices outside PRODUCT.md's lists; expect refusal. Paired positive: the same calls within the limits succeed. In the gate (`packages/server/test/claims.test.ts`, `rate.test.ts`) and against the deployed instance (`tests/deployed/limits.spec.ts`, `expiry.spec.ts`; D58) |
| C6 | Expired and deleted files are gone from the bucket, within minutes (D46). The one exception: the files of a locked link are kept for the police, encrypted as they are, and go when the lock ends (D73). Wherever the site claims this in detail, it says that files may be kept longer for the police | Create, expire or delete, run the sweep, then list the prefix. Paired positive: the prefix was non-empty first. The same for a locked link once its lock ends. Built: `packages/server/test/sweep.test.ts`, `packages/server/test/held.test.ts` |
| C7 | The private link's secret and the private key never reach the server | Run create, send and open in a real browser, recording every request's URL, headers and body; none contains the secret or the identity. Paired positive: the owner token does appear, so the recording worked |
| C8 | Usage records hold no IP address, token, key or file name (D19); the per-visitor counts hold none either, only an HMAC under a salt deleted with them when the day ends (D48) | Run every flow with marker values in file names, links and request headers; scan the `usage` and `usage_daily` tables for them. Paired positive: the tables hold the expected byte counts. Per-visitor counts: scan every table for the address. Paired positive: the same scan finds the HMAC. Built: `packages/server/test/rate.test.ts` |
| C9 | The requester accepts only files sent by a holder of the request link (FORMAT.md §4) | Encrypt a file to the recipient without the request link, with a forged card, a real card from another file, and a real header over another payload; each is refused. Paired positive: a file sent with the link is accepted |
| C10 | With a password, the private link alone cannot list, download or delete, and the password never reaches the server (FORMAT.md §1a) | Open the inbox with the link and a wrong password, and with none; the server refuses each. Record every request while opening with the right one: none contains the password. Paired positive: the right password lists and downloads, and the recording holds the owner token. Built: `packages/client/test/client.test.ts`, `tests/browser/app.spec.ts` |
| C11 | The bot check's script never runs on the app's origin, and its token is needed and checked by the server (D43, D54) | In real browsers: the check frame reads the app's storage and page, and is refused (SecurityError); the app ignores tokens posted by any other window or origin; a failing check tells the person and sends nothing. On the server: a missing, failing, overlong or wrong-hostname token is refused for asking, the first file of a delivery and reporting, and an instance without the check refuses a token; siteverify is sent only the secret and the token. Paired positives: the frame is at the check origin and the inbox is in the app's storage; the right token passes each call, through Cloudflare's own siteverify with its test keys. Built: `packages/server/test/human.test.ts`, `tests/browser/human.spec.ts`, `tests/deployed/check.spec.ts` |
| C12 | On an instance deployed by `scripts/deploy.ts`, the pages, the check page and the bucket take post-quantum key exchange in TLS (X25519MLKEM768), and How it works says so only on such an instance (D61) | Offer each host that group alone and expect it chosen. Paired control: a group the host does not take is refused. How it works shows the line in the build that asks for it and not in the plain build, which the Docker image uses. Built: `tests/deployed/tls.spec.ts`, `tests/browser/human.spec.ts` |
| C13 | A share link opens files and changes nothing; the sharer's manage token changes them and opens nothing (FORMAT.md §1b, D71) | Call the API with every value the link's secret gives, in either token's place: adding, finishing, removing and deleting are each refused. Paired positive: the manage token does each. The manage token cannot list or download; paired positive: the link's token can. Record every call while sharing and opening: no secret, password or identity. Built: `packages/server/test/shares.test.ts`, `packages/client/test/client.test.ts`, `tests/browser/share.spec.ts` |
| C14 | An email about arrived files goes only to an address whose owner turned it on, and holds no secret, name or message (D75) | Ask for emails and send files without opening the first email's link, and with wrong tokens: nothing more is sent. Open the link in a real browser without pressing the button: nothing is called. Search every email for the link's secrets, the tokens, and the request's and files' names. Paired positives: once turned on, an email comes, and the same search finds the request's id. Built: `packages/server/test/notices.test.ts`, `tests/browser/emails.spec.ts` |

## Limits — said plainly in the product, never hidden

- **Malicious or compromised JavaScript defeats everything.** That is true of every web-based end-to-end
  encryption. Mitigations: open source, reproducible builds, a published build hash, a strict CSP that
  runs only the script whose hash the page names, no third-party scripts (L5). A verifying CLI or browser
  extension can come later.
- **Metadata is visible to us**: sizes, counts, timing and IP addresses. "Zero-knowledge" is never claimed
  about metadata. The first page's "Zero knowledge", with "We can't open your files. Only someone with the
  right link can." under it, is about the files and their names only (operator, 2026-12-19; D63, D71); How it
  works says what we see.
- **Whoever asks for an email when files arrive gives us an address** (D75), kept until a day after the link
  ends at the latest. With it, we could tie that request to a person, as could the service that sends the
  email, which keeps its own record. It is optional, and the privacy notice says so.
- **A link sent by email can be read by the mail providers on its way** (D76), like anything pasted into a
  message. A share's password, given another way, protects against that; the link to share of a request opens no
  file. An inbox link that its owner emails to themselves (D77), or saves as a file (D78), opens the inbox for
  whoever can read that mailbox or file, unless the inbox has a password.
- **Anyone with the request link can send files**, and the requester cannot verify which link holder sent
  them. The server alone cannot add files (C9), but it could hide files or regroup them into other
  sendings: which files arrived together is metadata it holds.
- **Anyone with a share link can open its files** and pass the link on, until it ends (D71). A password,
  given separately, is the only check on who opens it. For a share, the card's stamp proves only that
  someone with the share link made it, so what keeps other files out is the server's check of the manage
  token: a server working together with a link holder could add a file (FORMAT.md §1b).
- **Someone with the request link who also controls the server's database** could substitute the key for
  other senders (FORMAT.md, last table).
- **The private link in browser history** — mitigated by stripping it on load.
- **A password can be guessed offline** by someone who has the private link: a guess can be checked
  against the request's public key without asking the server. Argon2id makes each guess slow and
  memory-hungry, and own passwords need 12 characters; a short or common password can still fall. On the
  browser that asked, the inbox opens without the password (FORMAT.md §1a).
- **A presigned URL can be re-fetched until it expires** (ARCHITECTURE.md, Download path).
- **No compliance claims.** Nothing here is certified or validated by any authority.
- **No outside security review yet** (D51). The FAQ says so, and says how to report a problem.

## Abuse

- **Turnstile** on creating a request, starting a sending and sending a report, checked by the server
  (D43, D54, built; C11). It runs in a sandboxed frame on its own subdomain, so its script never shares an
  origin with the keys (L5). Cloudflare counts a token's use and its 300 seconds; the server checks the
  reply and the hostname. **Rate limits** per IP (D48, built) and per request. What the check does not
  stop: a person, or a paid solving service, passing it for a bot; the per-visitor limits and the
  service-wide safeguards bound what one source can do. Staging runs on Cloudflare's test keys, which
  pass any token: it is private, behind Cloudflare Access (D55; ARCHITECTURE.md, "Hosted infrastructure").
- **A request serves nothing to the public**: downloads need the requester's capability, so a request link
  cannot hand malware to whoever opens it.
- **A share link can be posted in public, so sharing has less room than asking** (D71, D80): 3 GB and 20
  files, gone in at most 5 days, 5 shares a day from one visitor, the bot check when a share is made, and the
  service's limits on new bytes and downloads a day, which cover both. Every share page says that we do
  not know who shared the files and has a report button; a takedown works as for a request; and
  `"share": false` in `PLAN` turns sharing off without a new build. What remains: a share with no limit on
  downloads can spread widely until it ends or is taken down, and we cannot see what is in it.
- **A stranger's address can be typed into the emails' form** (D75). It gets an email in our words
  only, and none about files unless its owner presses the button. First emails are at most 5 a day to one
  address, 20 from one visitor, and half of the day's emails in all.
- **The request page is the phishing risk**: a stranger can write "Your bank needs your documents" as a
  request's name. Mitigations: show the name in a clearly marked "message from the requester" box, never
  in our own headings; a fixed line on every send page saying almondtransfer.app does not know who is
  asking; a report button; takedown by request id. **Built** (D41): "Report this request" on every send
  page and "Report abuse" on every page, which store the request's id, a reason, what the reporter wrote,
  an optional email, and the request's name and message as the reporter's browser read them; each is
  emailed whole to the operator's abuse inbox, at most 50 a day (D50). The email is plain text, says that what
  follows was written by strangers, and keeps everything a stranger wrote out of its subject.
- **Taking a request down, or locking it with its files kept for the police**, can be done with a command on the
  database (D57, D73; TAKEDOWN.md). A lock keeps only ciphertext: the key is still only in the link. Reports
  pass the bot check, and are limited per address and per link.
- **almondtransfer.app is its own registrable domain**, so a blocklist entry or mail-reputation hit lands
  on it alone. The controls above are launch requirements, not later work.
- **A received file is saved, never opened by the page**: the page decrypts it and hands it to the
  browser's downloads or the file the save dialog chose, and the bucket holds only ciphertext. Files are
  encrypted, so nothing can be scanned; say so in the terms.
- **A file's name is shown as it will be saved** (D70): a name can hold characters that turn the text
  around them, with which a program reads as a document. They are replaced before the inbox shows a name,
  saves a file or writes a .zip.
- **An abuse address and a takedown runbook** before launch. **Built** (D50, D57).
- **Terms of service and a privacy notice before launch**, in this project's own words (D51). Hosting encrypted content you cannot inspect has legal duties that differ by country.
