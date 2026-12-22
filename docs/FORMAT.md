# Format v1: links, keys, files

**Status: approved by the operator on 2026-12-17 (D21); the card's folder path approved on 2026-12-18
(D32); the optional password (§1a) approved on 2026-12-18 (D53); shared files (§1b) approved on
2026-12-21 (D71).** Any change needs the operator's approval
again (CLAUDE.md §3).

## In plain words

- **The private link holds one random secret.** Everything the requester needs is computed from it: the
  key that opens files, a token the server checks before it lists or deletes anything, and the request
  link. The server stores nothing that can open a file.
- **The request link holds a second key**, computed from the first; the server never sees it. It opens the
  request's name and message, and it lets the sender's browser confirm that the server handed over the
  requester's real lock (public key) and not a substitute.
- **Each file is a standard age file.** The `age` tool can open it too.
- **A password is optional.** With one, the private link alone opens nothing: the keys come from the link
  and the password together. The password never leaves the browser.
- **Sharing works the other way round, with the same parts.** The browser that shares makes the secret and
  sends the files itself; the share link holds the secret, so it opens them. A second secret, which never
  goes in the link, is what adds and deletes files.
- **Each file's name and folder travel in a small sealed card** that only the requester can open. The card carries
  a stamp that only someone with the request link can make, so the server cannot slip in files of its own.

## Building blocks

No new primitives. Each one is a published spec with external test vectors and comes from a library already
approved in D4b.

| block | spec | test vectors | library |
|---|---|---|---|
| file encryption, hybrid ML-KEM-768 + X25519 | age v1, C2SP `age.md` at `fc7f312aff09`, "mlkem768x25519 recipient stanza" | C2SP/CCTV `age/testdata`, 19 hybrid vectors | `age-encryption` (typage) 0.3.1 |
| key derivation, HKDF-SHA-256 | RFC 5869 §2.2, §2.3 | RFC 5869 Appendix A.1–A.3 | `@noble/hashes` |
| password stretching, Argon2id (§1a) | RFC 9106 §3, version 0x13 | RFC 9106 §5.3 | `@noble/hashes` |
| message authentication, HMAC-SHA-256 | RFC 2104 | RFC 4231 §4.2–§4.8 | `@noble/hashes` |
| hash, SHA-256 | FIPS 180-4 | RFC 6234 §8.5 test driver | `@noble/hashes` |
| sealing the name and message, ChaCha20-Poly1305 | RFC 8439 §2.8 | RFC 8439 §2.8.2, Appendix A.5 | `@noble/ciphers` |
| text encoding of keys, base64url without padding | RFC 4648 §5 (padding skipped, §3.2) | RFC 4648 §10 covers the standard alphabet; the two URL-safe characters need cases of our own | `@scure/base` |
| randomness | `crypto.getRandomValues` | — | the platform |

## Notation

- `HKDF(ikm, label)` is HKDF-SHA-256 (RFC 5869) with **salt** = UTF-8 `"almondtransfer.app/v1"`, **info** =
  UTF-8 `label`, **L** = 32 bytes. The salt is fixed and public; RFC 5869 §3.1 encourages a salt even when,
  as here, the input is already random. The labels keep every derived key to one purpose (§3.2).
- `‖` is concatenation. `b64u` is base64url without padding. Strings are UTF-8.

## 1. The private link's secret

`S` = 32 bytes from `crypto.getRandomValues`, made in the requester's browser.

| value | computed as | used for |
|---|---|---|
| `identity` | `HKDF(S, "identity")` | the age hybrid identity, which age.md defines as 32 bytes. It never leaves the browser |
| `recipient` | age `PrivateKeyToPublicKey(identity)`, encoded `age1pq1…` | the public key. Sent to the server and to senders |
| `ownerToken` | `HKDF(S, "owner token")` | proves the right to list, download, stop or delete. The server stores `SHA-256(ownerToken)` |
| `linkKey` | `HKDF(S, "request link")` | the request link's fragment |

The identity can be exported as `AGE-SECRET-KEY-PQ-1…` (age.md, Bech32) for use with the `age` tool.

## 1a. A password (optional, D53)

The requester may choose a password when asking. Then every value in §1's table is computed from `root`
instead of `S`:

```
salt      = the first 16 bytes of HKDF(S, "password salt")
stretched = Argon2id(P = UTF-8(NFC(password)), S = salt, p = 4, T = 32, m = 65536, t = 3)
root      = HKDF-SHA-256(IKM = S ‖ stretched, salt = "almondtransfer.app/v1", info = "password", L = 32)
```

Without a password, `root` is `S`, so every request made before stays as it was.

- **Argon2id's costs** are RFC 9106 §4's "SECOND RECOMMENDED option", for memory-constrained
  environments such as a phone's browser: 3 passes, 4 lanes, 64 MiB, a 128-bit salt and a 256-bit tag. The
  first recommended option needs 2 GiB, which a browser tab cannot count on. No secret value and no
  associated data are used.
- **The salt** comes from `S`, so it is unique for each request (RFC 9106 §3.1: "The salt SHOULD be unique
  for each password"; "16 bytes is RECOMMENDED"), and nothing is stored for it.
- **The password** is normalized to Unicode NFC, so the same password typed on another system gives the
  same bytes. An own password has at least 12 characters (code points). A suggested one has 12 to 64
  characters, drawn uniformly from `crypto.getRandomValues` (rejection sampling) from the kinds the
  requester picks: capitals, small letters, digits, symbols. Characters that look alike (`I O l 0 1`) are
  left out.
- **The server sees nothing new.** It gets the same `recipient` and `SHA-256(ownerToken)` as in §1, and
  cannot tell that a password was used.
- **What it stops.** Someone with the private link but not the password cannot compute the owner token,
  so the server will not list, download, stop or delete for them, and cannot compute the identity.
- **What it does not stop.** That person can still test guesses on their own computer, since a guess gives
  a `recipient` to compare with the request's public one. Argon2id makes each guess cost 64 MiB and three
  passes. A suggested password of 20 characters from all four kinds (about 122 bits) is out of reach; a
  short own password may not be. Hence the minimum length and the suggestion.
- **On the browser that asked**, the inbox opens without the password: that browser keeps `root` beside
  `S` (ARCHITECTURE.md, "Browser storage"). Anyone who can read that browser's storage can open it, as
  without a password (L5). Any other browser keeps only `S`, so it lists the inbox but asks for the
  password each time the inbox is opened.
- **A lost password** cannot be recovered by anyone: the files then cannot be opened.

## 1b. Shared files (D71)

A share is a request whose files come from the browser that made it. `S`, and every value in §1's table, are
made as for a request, with or without a password (§1a). One more value is made:

| value | computed as | used for |
|---|---|---|
| `manageToken` | 32 bytes from `crypto.getRandomValues`, independent of `S` | proves the right to add files, finish, remove files and delete the share. The server stores `SHA-256(manageToken)` |

**The share link** is `https://almondtransfer.app/s/<requestId>#<b64u(S)>`, or with a password `#p.<b64u(S)>`,
read and removed from the address bar as in §2. It holds `S`, so whoever has it, and the password if there is
one, can list and open the files.

**What each token proves:**

| | a request | a share |
|---|---|---|
| list, download | `ownerToken` | `ownerToken` |
| add files | no token: the request link is enough, by design | `manageToken` |
| finish or stop, remove files, delete | `ownerToken` | `manageToken` |

- Whether a request is a share is fixed when it is made. The server refuses `ownerToken` where a share needs
  `manageToken`, and never accepts one in place of the other.
- `manageToken` travels and is checked as `ownerToken` is (§5).
- `manageToken` cannot be worked out from the share link, and opens nothing by itself.
- The sharer's browser keeps `S`, `root` and `manageToken` (ARCHITECTURE.md, "Browser memory of requests").
  Another device with the link can open the files, not delete them. If that browser forgets, nobody can
  delete the share early; it still ends on time.

**What it does not do:**

- Anyone with the link can open the files and pass the link on. A password, given separately, is the only
  check on who opens it.
- For a request, the card's stamp (§4) shows a file came from someone with the request link. For a share,
  everyone with the share link can make that stamp, so what keeps other files out is the server's check of
  `manageToken`. A server working together with someone who has the link could add a file.

## 2. Links

- `requestId`: 16 bytes from the server's CSPRNG, `b64u` (22 characters).
- **Request link**: `https://almondtransfer.app/r/<requestId>#<b64u(linkKey)>`
- **Private link**: `https://almondtransfer.app/o/<requestId>#<b64u(S)>`, or with a password (§1a)
  `https://almondtransfer.app/o/<requestId>#p.<b64u(S)>`. `p.` tells the page to ask for the password; `.`
  is not in the base64url alphabet, so the two forms cannot be confused. Like the rest of the fragment, it
  never reaches the server.
- **Share link** (§1b): `https://almondtransfer.app/s/<requestId>#<b64u(S)>`, or with a password
  `https://almondtransfer.app/s/<requestId>#p.<b64u(S)>`.
- Each page reads its fragment, then removes it from the address bar and history (`history.replaceState`).
- A fragment that does not decode to exactly 32 bytes is refused.
- The link does not carry the format version. The server returns `format: 1` with the request, and a client
  refuses any other value. Preventing a downgrade becomes a question only when a v2 exists.

From the request link, a sender's browser computes:

- `noteKey` = `HKDF(linkKey, "note")`
- `uploadKey` = `HKDF(linkKey, "upload")`

The request link reveals neither `S` nor anything derived from it but these two keys, so it cannot open
files or act as the owner (C3).

## 3. The request card: name, message and the recipient check (D6, C4)

Plaintext: UTF-8 JSON `{"name": string, "message": string}`, the name at most 200 bytes and the message at
most 2,000. Both may be empty, but the card is always made, because it also vouches for the recipient.

```
sealedNote = 0x01 ‖ nonce ‖ ChaCha20-Poly1305(key = noteKey, nonce, plaintext, aad)
nonce      = 12 bytes from crypto.getRandomValues
aad        = UTF-8("almondtransfer.app/v1 note") ‖ 0x00 ‖ UTF-8(recipient)
```

- `0x01` is the version byte. The server refuses a `sealedNote` over 4,096 bytes.
- `noteKey` seals exactly one message. The nonce is random anyway, so a repeat stays impossible even if a
  later version re-seals (RFC 8439 §4: nonce uniqueness is "the most important security consideration").

**The sender's check (C4).** Before encrypting anything, the sender's browser opens `sealedNote` using the
`recipient` the server returned. If the server substituted the recipient, the associated data differs and
opening fails. The page then refuses: "This link doesn't match its request. Ask for a new link."

## 4. Each file: a body and a card

**Body.** An age v1 file of exactly the file's bytes, with one `mlkem768x25519` recipient: the request's
`recipient`. Nothing is added, so `age -d -i key.txt body.age` gives back the original file. It is stored
in the bucket and uploaded in fixed-size parts (D17).

**Card.** A second age v1 file, to the same recipient, whose plaintext is `tag ‖ M`:

```
M   = UTF-8 JSON {"name": string, "path": string, "type": string, "size": integer,
                  "header": b64u(SHA-256(H))}
H   = the body's age header: every byte from the start through the LF that ends the "--- " line
      (age.md, ABNF rule `end`)
tag = HMAC-SHA-256(uploadKey, M)          -- 32 bytes
```

The name is at most 255 bytes and the type at most 127; `size` is the number of plaintext bytes. `path`
is the folders the file was in, relative to what the sender chose, joined with `/`, or empty for a file
chosen on its own: at most 1,024 bytes, and each folder name is non-empty, is not `.` or `..`, and holds
no `/`, `\`, or control character (U+0000 to U+001F, U+007F). Sealing and opening both check every field,
because a sender can skip the app. The card is
stored in the database, sent with the upload's completion. The server refuses a card over 4,096 bytes.

**The requester's checks, in order:**

1. Decrypt the card with `identity`.
2. Check `tag` against `M` with `uploadKey`, in constant time. If it fails, the file is not listed, and the
   page says how many files failed their check.
3. Before decrypting the body, hash its age header and compare with `M.header`. If they differ, refuse.
4. Stream-decrypt the body. On any error, discard everything written so far. After the last chunk, check
   that the byte count equals `M.size`.

**Why the server cannot add files (new claim C9).** The server knows the recipient, so it can make valid
age files. But it lacks `uploadKey`, so it cannot make a card that passes step 2. Reusing a real card with
another body fails step 3, because the card names its body's exact header. Pairing a real header with
another payload fails step 4: the header fixes the file key, and age.md states that age files "are not
malleable without knowledge of the file key". Binding the card to the header costs one SHA-256 over about
1.6 KB, not a second pass over the file.

**What it does not stop.** Anyone with the request link can send files, by design, and can make valid
cards for them.

## 5. The owner token on the wire

The token travels as `b64u(ownerToken)` in a JSON request body, never in a URL or a header. The server
hashes what it receives with SHA-256 and compares it in constant time with the stored hash.

## 6. Rules for every implementation

- All random values come from `crypto.getRandomValues`, or the server platform's CSPRNG.
- Zero `S`, `identity`, `linkKey` and the keys derived from them (`fill(0)`) when done. One limit:
  typage takes the identity as a string, and JavaScript cannot erase a string.
- Decoders reject: wrong lengths, non-canonical base64url, unknown version bytes, JSON with missing or
  extra fields, and values over the size limits.
- Name, path, type and message are untrusted text. Render them with `textContent`. When saving a file,
  replace path separators, control characters and the characters that turn text direction (U+202A to
  U+202E, U+2066 to U+2069) in its name, show it by that same name, and rebuild its folders only from
  the checked folder names of `path`.

## 7. Tests (Phase 1 exit)

- **Known-answer tests**: Argon2id, RFC 9106 §5.3; HKDF, RFC 5869 A.1–A.3; HMAC-SHA-256, RFC 4231 §4.2–§4.8; SHA-256, RFC 6234
  §8.5; ChaCha20-Poly1305, RFC 8439 §2.8.2 and A.5; age, the 19 CCTV hybrid vectors.
- **Derivations** have no external vectors. They are cross-checked against an independent implementation
  (HKDF and HMAC in Python's standard library; `identity` to `recipient` with `age-keygen -y`; §1a with
  Node's `node:crypto`, which is OpenSSL's Argon2id and HKDF) and are never called "verified".
- **Attacks**, each seen failing once against a deliberate break: wrong `linkKey`; substituted recipient;
  altered `sealedNote`; card with a bad tag; real card with another body; real header with another
  payload; truncated body; size mismatch.

## Choices made, and the alternatives

| choice | alternative | why this one |
|---|---|---|
| `identity` derived from `S` | `S` is the identity | One root secret, one purpose per key. Costs nothing |
| The password mixed into the keys (§1a) | A password the server checks | The server never sees the password or anything checked against it, and the link alone cannot even fetch the files. A server check would add a stored hash and a claim to test |
| The salt from `S` | A random salt stored on the server | Unique per request either way; nothing to store or fetch before asking for the password |
| One 32-byte key in the request link, vouching for the recipient through the card | A 32-byte public-key fingerprint as well | A link 43 characters shorter. The fingerprint would also stop someone holding the request link who **also** controls the server's database. That combination is narrow, and a server that can change its JavaScript defeats either design anyway (THREAT-MODEL.md, Limits) |
| Card bound to the body's age header | Card bound to SHA-256 of the whole body | No second pass over up to 5 GB, and a mismatch is caught before any decryption instead of at the end |
| Body is a plain age file; the card is separate | The card inside the body | The `age` tool can open the body directly |
