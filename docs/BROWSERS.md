# Browsers and limits

Written from public documentation and bug trackers at the time of writing. **Everything marked "verify"
is to be confirmed on real devices before launch**, not assumed.

## What works everywhere

- **Encryption**: every current browser over HTTPS. ML-KEM-768 + X25519 and the payload cipher run as
  plain JavaScript or WebCrypto. Very old browsers (for example Internet Explorer) are not
  supported; say so in one line rather than failing silently.
- **Uploading**: every current browser. Encrypt one part into a bounded buffer and send it with a normal
  `fetch`. **Do not use streaming request bodies** (`duplex: 'half'`): only Chromium supports them.

## Saving a large download — where browsers differ

| browser | approach | notes |
|---|---|---|
| Chrome, Edge, Brave, Opera (desktop) | `showSaveFilePicker`, write directly to the file | best. No limit but free disk space |
| Firefox (desktop) | no `showSaveFilePicker` (Mozilla's position is negative). Service-worker streamed download, or decrypt into the origin private file system (OPFS) and then save | verify at 5 GB, including private windows |
| Safari (macOS) | no `showSaveFilePicker` (Apple opposes it). Service-worker downloads have a history of WebKit bugs (for example WebKit bugs 182848 and 258412). Fallback: decrypt into OPFS, then save from the disk-backed file. Writing to OPFS from a page (`createWritable`) needs Safari 26 or later | needs about 2× the file size free for a moment. Worked on a real Mac on 2026-12-19 |
| Safari (iPhone, iPad) | as Safari, so iOS and iPadOS 26 or later, limited by the device's free storage. Service-worker downloads have been reported as 0 KB on iOS | fine for documents. For files over about 1 GB, suggest a computer. Reported not working on 2026-12-18 (D39); **worked on a real iPhone on 2026-12-19, except in a private window, where downloads fail**: Safari's private windows refuse OPFS, and the page then says to use a normal window (D62; checked by the operator on a real iPhone on 2026-12-19) |
| Chrome (Android) | verify which of the above applies | verify |

**What the app does** (`packages/web/src/save.ts`, D36): where `showSaveFilePicker` exists, it asks first
thing in the click, then writes straight to the chosen file. Elsewhere it writes into OPFS, then hands the
disk-backed file to the browser's downloads through a link: no service worker. It also shows that link as
a "Save file" button, since Safari may ignore a download started by script long after the tap (D39). A
browser that cannot write to OPFS is told to update before anything is downloaded. A failure removes what
was written. Files left in OPFS are removed an hour later, the next time an inbox opens.

**Checked in Playwright 1.66 on 2026-12-18** (`tests/browser/app.spec.ts`), in Chromium 160, Firefox 162
and WebKit 27.2, with small files: a single file and a .zip saved through OPFS match the originals, and a
download that fails its check leaves nothing; the "Save file" button saves the same file again; and a
browser without `createWritable` is told to update and downloads nothing. WebKit's OPFS needs a persistent profile there (its default
test context refuses it, at `getDirectory`, as Safari's private windows do), and keeps its files between test runs. That
default context is the test of the private-window message (D62). Chromium's save dialog cannot be shown in
a test: the test answers it with a file in OPFS, and checks what the app wrote. **Checked by hand on
2026-12-19** by the operator, on staging, in Safari on macOS and on an iPhone: asking, sending, opening
and saving, the QR code, and an inbox with a password; then on almondtransfer.app, a transfer and a
report. **Not yet checked**: Android, private windows other than the iPhone's, and saves of several GB on
real devices.

**Integrity checks and "not modified"**: Playwright's WebKit refuses a script or stylesheet with an
integrity hash when the server answers "304 Not Modified" (seen on staging and locally, 2026-12-18);
Chromium and Firefox do not. The app's script and styles are now inside the page (D49), so there is no
such file to check. Real Safari loaded every page on 2026-12-19.

**Asking before leaving** (D62): the page cancels `beforeunload` while leaving would lose something. In
Playwright 1.66 all three engines then ask, and leave once it lets go (`tests/browser/app.spec.ts`). Real
browsers ask only after the person has clicked or typed on the page, in their own words. **Not yet
checked on a real phone**: iPhone Safari is not known to ask when a tab is closed, so there the page's
own "Keep this page open" line is what warns.

**Email the link** (D76) is a `mailto:` link that opens in a new tab. In Playwright 1.66 the page stays, and
asks nothing (`tests/browser/emails.spec.ts`); no mail program is there to open. **Not yet checked on real
devices**: that Safari and phones open their mail program and leave no empty tab behind.

Rules:

- **Feature-detect, never sniff the user agent.**
- **Before an OPFS download, check `navigator.storage.estimate()`** and refuse with a clear message if
  there is not enough space.
- **Never build a whole file in memory** as a fallback (a `Blob` of chunks): that breaks L4 and crashes
  tabs at large sizes.

## Limits

| limit | value | set by |
|---|---|---|
| per request | at most 5 GB, 50 files, a link that works 3 days, files kept 3 days after they arrive, 5 downloads per file; the requester may choose less | us — PRODUCT.md |
| one object in R2 | about 5 TB (10,000 parts) | R2 |
| multipart part size | minimum 5 MiB except the last; uniform | R2 |
| browser memory | about one part (~16 MiB) plus a few chunks, whatever the file size | our design |
| speed | the user's connection; encryption is not the bottleneck | — |
| tab | must stay open while sending or saving | browsers |
| private or incognito windows | browser memory of requests is lost on close; use the private link | browsers |
| the bot check (D54) | needs Cloudflare's script from challenges.cloudflare.com, in the check page's frame; a blocker that stops it stops asking, sending and reporting on the hosted service, and the page says so after 20 seconds | Cloudflare |
| a password (FORMAT.md §1a) | Argon2id takes 64 MiB for about a second once, when the inbox is made and each time another device opens it: 0.5 s in Chromium and Firefox, 0.9 s in WebKit on a laptop | our design |
| storage quota for OPFS | large on current browsers (Chromium up to ~60% of disk per origin); much smaller in incognito | browsers — check at runtime |

## Test matrix — Phase 3 exit

- **Automated in CI**: Playwright on Chromium, Firefox and WebKit.
- **Before launch, on real devices**: the latest two versions of Chrome, Edge, Firefox, Safari on macOS,
  Safari on iPhone, and Chrome on Android. **Playwright's WebKit is not Safari.** A device-testing service
  costs money: ask (CLAUDE.md §3).
- For each: request, send a 5 GB file, save it, compare a hash of the saved file with the original.
- On an iPhone and an Android phone: scan the links page's QR code with the camera app, from a laptop
  screen, and check it opens the link to share (D42).
- On an iPhone and an Android phone: make an inbox with a password, open its inbox link on another
  device with the password, and note how long it takes (D53).
- **Done on 2026-12-19**: Safari on macOS and on iPhone, above. **Left**: Chrome on Android, and a 5 GB file
  on a real device.
