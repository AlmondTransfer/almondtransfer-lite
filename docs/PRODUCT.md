# Product

## In one sentence

Share files with one link, or ask anyone for theirs, with post-quantum end-to-end encryption — no accounts,
nothing to install, nothing to understand.

## Who it is for

Non-technical people. An accountant collecting tax documents from clients, a lawyer collecting evidence, a
clinic collecting forms. **Neither side should need to know what encryption is.**

## Simplicity rules

- **One main button per screen.** Everything else is secondary and visually quieter.
- **People don't read** (operator, 2026-12-22). The fewest words that are true, one short sentence where a
  paragraph is tempting, and no small print under a field. The detail is on How it works and in the questions.
- **Write the way a person talks** (operator, 2026-12-22). Whole, ordinary sentences, each thing said once. No
  slogans, no strings of clipped sentences, and no colon where "so", "and" or "because" would do.
- **Plain words**: "Share files", "Ask for files", "Send files", "Download". Never "key pair", "KEM",
  "fragment" or "ciphertext" on the main screens.
- **Share, never Send, for files that go out with a link**: nothing is sent to anyone (D71). "Send" is for
  the person who answers a request.
- **No algorithm picker.** Everyone gets the same strong setting.
- **No setup**: no account, no install, and no email address unless someone wants to be told when files
  arrive.
- **The browser remembers what was asked for and shared** on that device, so coming back just works. The
  inbox link (the private link) opens an inbox anywhere else; shared files are deleted early only from the
  browser that shared them.
- Errors say what happened and what to do next, in one sentence.
- Technical detail — algorithms, what the server sees, limits — lives on a "How it works" page.

## The screens

Design B, chosen by the operator on 2026-12-18: a green column with the words on the left, the action on
the right; on a phone the green part sits above the action.

### The first page: Share files, and Ask for files

- **Two tabs above the form** (D71, operator 2026-12-21): **Share files** on the left, open at `/`, and
  **Ask for files** at `/ask`, so a link can open either one. Choosing one changes only the form; what was
  chosen or typed in the other stays.
- **The green column is the same for both.** At the top, large: **Post-quantum, end-to-end encryption**
  (also on the pages that a request link and a share link open). Then *Share and receive files
  privately.*, one line on what the two tabs do, and six promises (D63): Zero knowledge, Zero login, Zero
  tracking, Zero installs, Zero leftovers, Zero cost, each with one line. Under them, what this browser
  remembers: **Your shared files** and **Your inboxes**.
- At the top of every page, **View source**, GitHub's mark linking to the code.

### 1. Ask for files (the requester)

- One button: **Create my links**, and under it: *You'll get a private link to your inbox, and a link
  to send.* Above it, always shown, **Options**:
  - a name ("Q4 receipts") and a short message, both optional;
  - **Link works for**: 10 minutes, 1 hour, 1 day or 3 days (default 1 day). Files are kept for the same
    time after they arrive;
  - **Files allowed**: 1, 10, 25, 40 or 50 (default 25). Each file in a folder counts;
  - **Total size limit**: 10 MB, 100 MB, 1 GB or 5 GB (default 1 GB);
  - **Downloads allowed**: 1, 2, 3 or 5 (default 3);
  - **Password** (optional, off by default; D53): a switch. On, it suggests a random password of 20
    characters, shown, with a show/hide eye and **Copy**, and how strong it is in plain words. The
    requester can type their own (at least 12 characters) or change the suggestion's length (12 to 64)
    and its kinds of character (A–Z, a–z, 2–9, symbols). In red: *Nobody can reset it, not even us.*

  The defaults (D64) are enough for most requests, and keep less for less long. Fixed choices, not
  free entry: fewer mistakes, and the server checks each value against the same list (L7).
- Then **"Save your inbox link, then share the other one."** (D76), with what was chosen in one line ("Works
  for 1 day · up to 25 files · 1 GB total · 3 downloads", and "password on" with one), both links shown in
  full in two boxes that look different, and **Ask for more files**, back to the form:
  1. **Your inbox link**, marked "Keep private". First, in red: *Save this link now.
     Don't share it. If you lose it, we can't get it back.* Then **Copy inbox link**, **Email it to myself** (D77), which writes it into an
     email in the person's own mail program, **Save as file** (D78), a small text file with the link, and **Open your inbox**, in a new tab so the links stay on
     screen. With a password, the warning names both, and the password is shown hidden, with
     an eye to show it and **Copy password**. Under them, on an instance that sends email, **Get an email
     when files arrive** (optional; D75): an address, and **Confirm email**. It says that this
     only tells them when someone sends a file, and that they still have to save the inbox link, or email it
     to themselves. Nothing else is sent until the address is confirmed. The first email has one button and says nothing of an inbox or files, in case it reaches the wrong person (D79). It opens a page with one button, **Confirm my email**, and then "You're all set". Every later one has a link to
     **Stop these emails**.
  2. **Link to share**, with **Copy link to share**, **Email the link**, **Share** where the device has a
     share sheet, and **QR code**, which shows the link as a QR code to scan with a phone (D42): "People
     use it to send you files. They can't open anything." **Email the link** opens the person's own mail program with
     the message written: the link, when it ends, and the request's name and message. None
     of these buttons offers the inbox link.

### 2. Send files (anyone with the request link)

- Shows who is asking (the name and message, in a clearly marked box) and the limits in one line.
- **Drop files or folders here**, or **Choose files** / **Choose a folder**. Folders keep their structure.
- The chosen files and folders are listed, each removable, then one button: **Encrypt and send
  26 files**. Everything sent with one press is one sending. A file chosen again is listed once, and the
  page says so.
- While sending: one bar for everything, and a row per file or folder, each saying its state in words:
  Waiting, Sending with how much has arrived, Sent. Colour alone is not a state. Each piece of a file is
  encrypted on the device just before it is sent, so encrypting is not shown as a step of its own; the
  page says once that files are encrypted on this device before they leave it (D44). **Stop sending**
  aborts.
- Done: "Sent. Only the person who asked can open them." and **Send more files**.

### 3. Your inbox (the requester)

- Opens automatically on the device that created the request; elsewhere through the inbox link. With a
  password, other devices ask for it each time: "That password isn't right" when it is wrong.
- One row per sending, newest first. **One file** shows its name and type, with **Download**. **Several**
  show as "26 files", with **Download all**: one .zip, folders kept, made on this device. "See what's
  inside" lists the names. Decryption happens in the browser while saving.
- Each row says when it arrived, when it will be deleted (in amber when under a day), and the downloads
  left, with **Delete** for that sending. Each is marked **Unverified** in red; on hover, tap or focus:
  "Anyone with your link can send files, so only open what you were expecting."
- A download shows a bar and its percentage. Where the browser saves through its own storage, it then
  shows **Save file**, in case the download did not start by itself (D39).
- Secondary: **Copy link to share**, **Copy inbox link**, **Stop accepting files**, **Delete everything
  now**.
- On a phone, sendings over about 1 GB show a note suggesting a computer (`BROWSERS.md`).

### 4. Share files (the sharer)

- **Drop files or folders here**, as on screen 2, then **Options**, always shown: a name and a message,
  both optional; **Password**, as on screen 1; **Link works for**: 10 minutes, 1 hour, 1 day, 3 days
  or 5 days (default 1 day); **Downloads per file**: 1, 5, 10 or no limit (default 10).
- One button: **Encrypt and share 3 files**, and under it: *You'll get one link to share. Only you can
  delete the files.* The upload shows what sending shows. Stopped, nothing is shared yet: **Encrypt and
  share the rest** goes on, and **Start over** deletes what was uploaded.
- Then **"Your link is ready to share."**, with what was chosen in one line. **Your link**, in full,
  with, first, in red: *Anyone with this link can open the files.* **Copy link**, **Email the link** (as
  on screen 1; it says that a password is needed, never which), **Share** and **QR code**. With a password,
  the warning names both, and the password is shown hidden, with **Copy password**. The
  page asks before it is left until these are copied. Under it, **See or delete your files**; a window that
  keeps nothing says instead that nobody can delete the files early.

### 5. Shared files (anyone with the share link)

- The sharer's name and message, in a marked box that says we don't know who wrote them, with **Report
  these files**; when the files are deleted; and the password first, if there is one.
- One row per file or folder, each with **Download** and the downloads left, if there is a limit. On a
  phone, over 1 GB, the note on screen 3 (D80). One button: **Download all**, one .zip with its folders, or the file itself if there is one. Nothing here
  deletes anything.

### 6. Your shared files (the browser that shared them)

- **Copy link**; one row per file or folder, with how often it was downloaded, and **Delete**; **Delete
  everything now**. Any other browser says that only the one that shared the files can delete them.

### Frequently asked questions, and Report abuse

- **Frequently asked questions** (`/faq`, linked by that name from every page): short answers in plain
  words: whether to share or ask, who can open shared files and delete them, what post-quantum and
  end-to-end mean, who can open the files, the password, what we can see, how long files are kept, the limits, a lost inbox link, emails when files arrive, sending a link by email, trusting received files, whether it is
  free and open source, and that no outside firm has checked it yet (D51), with links to the code and to
  its security policy.
- **Report abuse** (`/report`), in every page's footer, **Report this request** on every send page, and
  **Report these files** on every page of shared files:
  the link, what's wrong (phishing or a scam, malware, harassment or threats, violence or extremism,
  private images shared without consent, child sexual abuse, copyright, something else), what happened (at
  least 15 characters, D50) and an email (optional). An inbox link is refused before anything is sent
  (D41). After it is sent the page only says thank you (operator, D73).
- **Terms of service** (`/terms`, with what may not be done) and **Privacy notice** (`/privacy`), in
  every page's footer on the hosted service (D56): plain words, in this project's own (D51).

## Limits — enforced server-side (L7)

Whoever makes the link may choose less where there is a choice (Options).

| limit | asking, at most | sharing, at most (D71) |
|---|---|---|
| total size per link | 5 GB | 3 GB, no choice (D80) |
| files per link | 50 | 20, no choice |
| how long the link works | 3 days; the shortest choice is 10 minutes | 5 days; the shortest is the same (D80) |
| how long a file is kept | the same time, from when it arrives | until the link ends |
| downloads per file | 5 | no limit |
| links made per IP per day | 20 | 5 |

Calls a minute per IP: 10 new links, 120 files started, 5 reports, 600 calls in all (D48).

**A clock per file, when asking** (D32). The link stops taking files when its time is up; each file is kept for the
same time after it arrives, so a file sent late is not deleted moments later. "Your inbox" shows each
sending's time left. **One clock for a share**: it starts when the last file has arrived (D71).

## What it may say, and what it must never say

**May say, because the code makes it true:**
- "End-to-end encrypted." "Encrypted on your device before it is sent." "We can't open your files."
- The first page's headline (D72): "Share and receive files privately." Under it: "End-to-end
  encrypted, and built so not even we could open them with a quantum computer." It says "built so" because
  that is what ML-KEM is designed for, not something anyone has proved. Never "complete privacy": we see
  sizes, counts, times and IP addresses.
- "Post-quantum: ML-KEM-768 with X25519 (hybrid)."
- On an instance deployed to Cloudflare by `scripts/deploy.ts` only: "Connections to this site and its storage
  also use post-quantum key exchange when your browser supports it" (D61, checked after every deploy).
- "Files are deleted 3 days after they arrive" (or the time chosen), "or sooner if you delete them." For
  shared files: "deleted when the link ends." Where this is told in detail (the questions, How it works, the
  terms and the privacy notice), so is the one exception: files we must keep longer for the police (D73).
- "Only you can open them", about files someone asked for only. About shared files: "Anyone with this link
  can open the files."
- The first page's promises (D63), true of both tabs (D71): "Zero knowledge: We can't open your files. Only
  someone with the right link can." "Zero login:
  No account, no sign-up. Just a link." "Zero tracking: No ads, no trackers, no cookies that follow you."
  (no cookies at all, seen 2026-12-19 on the first page and the check page in three browsers; the bot
  check is Cloudflare's, named on the privacy page). "Zero installs: Nothing to download, for you or
  for them." "Zero leftovers: Files delete themselves after the time you choose." (C6: within minutes.)
  "Zero cost: Free and open source."

**Must never say:** "military grade", "certified", "compliant", "FIPS validated", "government approved",
"anonymous", "untraceable", "unhackable", "we verify who sent files", or "zero-knowledge" about metadata.

**Says plainly on "How it works":** the server sees file sizes, counts, timing and IP addresses; it counts
requests, files, bytes and downloads per day to run the service and stop abuse, and those counts hold no IP
address, file name or content; to limit how many requests one connection makes in a day, it keeps a
coded form of the IP address until the day ends, then deletes it; if someone asks for an email when files
arrive, it sees their address, and keeps it until a day after the link ends at the latest (D75); a copy of each abuse report goes to the
people who run the site, who keep it as long as they need to deal with the abuse; a link may be taken
down, and files may be kept longer for the police; anyone with the request link can send files; the
requester cannot verify who sent them; anyone with a share link can open its files; a compromised website
could serve altered code (`THREAT-MODEL.md`).

## Out of scope for v1

- Accounts and teams.
- Previews. Virus scanning, which is impossible on end-to-end encrypted
  files. Mobile apps.

## Footer

Every page's footer: "By Almond Transfer", linking to almondtransfer.com.
