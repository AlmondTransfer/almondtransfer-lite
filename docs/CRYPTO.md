# Cryptography

**The KEM** (DECISIONS D4): **hybrid ML-KEM-768 + X25519**. **The file format is age** (D4b): the checks
below held. The exact format is in `docs/FORMAT.md`.

## Why ML-KEM-768

NIST's recommended default ML-KEM level. Both 768 and 1024 resist quantum computers; 768 has the smaller
public key (1,184 bytes against 1,568) and ciphertext (1,088 against 1,568), and the public key travels in
every request.

## Format — age

The exact v1 construction is in **FORMAT.md** (approved, D21).

age (C2SP specification `age-encryption.org/v1`) has:

- a streaming payload: ChaCha20-Poly1305 in a STREAM construction with 64 KiB chunks and a last-chunk flag;
- a TypeScript implementation, **typage**, that runs in browsers;
- a **hybrid post-quantum recipient** (ML-KEM-768 + X25519; recipients start `age1pq1`);
- test vectors in C2SP's CCTV repository.

**Verify:**

1. the current spec text for the hybrid recipient;
2. that typage implements it, in which version, and who maintains and has reviewed it;
3. that typage's hybrid recipient interoperates with the `age` command-line tool's post-quantum recipient;
4. that test vectors exist for it;
5. that typage's streaming API handles a 5 GB file at flat memory in a browser.

If all hold, use age: a published format, external vectors, no invented construction, and **anyone can
decrypt a downloaded file offline with the `age` CLI** — a strong trust signal for an open-source tool.

## Verification — 2026-12-17

All five held. Point 2 carries an audit caveat. Phase 1 found a defect in the same library, now worked around (below, and D23).

| # | check | result |
|---|---|---|
| 1 | Spec text | **Holds.** C2SP `age.md` at commit `fc7f312aff09` (2026-07-29), section "The MLKEM768-X25519 (i.e. X-Wing) hybrid post-quantum recipient type": identity = 32 bytes from a CSPRNG (`AGE-SECRET-KEY-PQ-1…`); recipient `age1pq1…`; the file key is wrapped with HPKE SealBase (RFC 9180 §6.1), KEM MLKEM768-X25519 from draft-ietf-hpke-pq-03 / filippo.io/hpke-pq, KDF HKDF-SHA256, AEAD ChaCha20Poly1305, `info = "age-encryption.org/mlkem768x25519"`, empty aad. Section "Payload": 128-bit file key, 16-byte nonce, payload key = HKDF-SHA-256(file key, salt = nonce, info = "payload"), 64 KiB ChaCha20-Poly1305 chunks, nonce = 11-byte big-endian counter ‖ last-chunk flag |
| 2 | typage implements it | **Holds, with a caveat.** npm `age-encryption` 0.3.1 (2026-08-28, BSD-3-Clause, git `38b8b10cb224`): hybrid recipients since 0.3.0 (2025-12-29), streams since 0.2.4. Sole npm maintainer: Filippo Valsorda, age's author. Its README mentions no audit. Its ML-KEM-768 + X25519 comes from `@noble/post-quantum` `^0.5.3` (resolves to 0.5.4; `lib/recipients.ts` imports `MLKEM768X25519` from `@noble/post-quantum/hybrid.js`). noble's README (0.8.0) says it "has not been independently audited yet" and was self-audited at 0.6.1 (Apr 2026): **the 0.5.x line typage uses predates even that self-audit.** The outside review must cover both, as shipped |
| 3 | Interop with the `age` CLI | **Holds.** age v1.4.0 (built from source) against typage 0.3.1, 22 of 22 checks: each derives the same public key from the other's identity; round trips both ways at 0, 1, 65 535, 65 536, 65 537 and 5 242 883 bytes; both refuse a wrong identity, a flipped bit and a dropped last chunk, and accept the unmodified file. The script was a scratch check; Phase 1 makes it a test |
| 4 | Test vectors | **Holds.** C2SP/CCTV `age/testdata` has 19 hybrid vectors (`hybrid*`, `armor_hybrid`) of 147, including corrupted ML-KEM and X25519 shares, a low-order point and non-canonical encodings. npm `cctv-age` 0.2.0 contains all 19, and typage's tests run them. They test decryption; encryption is randomised and is covered by point 3 |
| 5 | 5 GB at flat memory | **Holds in Node and in Playwright's three browsers.** typage's STREAM code reuses one 64 KiB buffer. Node 26, streaming encrypt: memory retained after a forced GC stayed at about 11 MiB at every 512 MiB step up to 4 GiB; peak RSS was 115 MiB at 64 MiB, 152 MiB at 1 GiB and 215 MiB at 4 GiB, which is allocator slack, not retention. A 1 GiB typage file decrypted with the `age` CLI to the same SHA-256. **Browsers, Phase 1 (`pnpm test:large`): holds in Playwright's Chromium, Firefox and WebKit** — 5 GiB encrypted and decrypted in a tab, checked byte for byte. Chromium held 2.7 to 5.8 MiB after each forced garbage collection, and the whole browser peaked at 329 MiB; WebKit peaked at 462 MiB; Firefox frees memory late, in swings up to 1.4 GiB. In all three, the floor of the browser's memory did not rise (by 8, -17 and -32 MiB from the first 3 GiB to the last 2). A deliberate leak of one chunk in eight raised it by 341, 441 and 300 MiB and failed the test in all three. Real Safari and a real iPhone remain for before launch (BROWSERS.md) |

What this changes:

- **The identity is 32 bytes, so it fits in the private link.** No server-side vault is needed (D11).
- **The header comes first.** One hybrid recipient makes a 1,627-byte header (measured), followed by the
  16-byte payload nonce. Upload parts therefore cannot be both uniform and aligned to chunks (D17).
- **Decryption releases each chunk once it verifies.** Truncation is detected only at the end, so the
  download code must discard the partial output whenever decryption fails.
- **Pin `age-encryption` exactly**, and drop the override (D23) once typage requires `@noble/post-quantum`
  0.6.1 or later.

**Phase 1 finding (D23).** `@noble/post-quantum` 0.5.4 does not refuse a malformed ML-KEM-768 public key.
FIPS 203 requires encapsulation to check that every 12-bit value of the key is below q = 3329; noble's
check re-encodes the decoded key, but its 12-bit decoder does not reduce mod q, so the comparison always
matches. NIST's ACVP `encapsulationKeyCheck` vectors (all five invalid keys accepted) and a key we broke
ourselves show it. 0.6.1 and 0.8.0 refuse all of them. Everything else in those vectors (key generation,
encapsulation, decapsulation with implicit rejection) matched. **Resolved (D23):** typage now runs on
0.6.1 through a pnpm override (0.8.0 renames the exports typage imports), and every test passes on it.

## Fallback, if age stops fitting (not chosen)

- **KEM**: X-Wing (`draft-connolly-cfrg-xwing-kem`; check its current revision) from `@noble/post-quantum`.
  Check the export, the revision it follows, and the audit status (at the time of writing: self-audited,
  not independently audited). Pin the exact version.
- **Key derivation**: HKDF-SHA-256 with fixed, versioned labels.
- **Payload**: STREAM with AES-256-GCM through WebCrypto. Nonce = chunk counter ‖ last-chunk flag; a fresh
  key per file makes counter nonces safe. 64 KiB chunks.
- **Header**: format version, KEM id, KEM ciphertext, encrypted manifest (name, type, size). Bind the
  header into the key derivation so any change to it yields wrong keys.

Write the exact construction with spec citations before any code. It needs operator approval.

## The private link carries the key (ARCHITECTURE.md, D11)

The private link's fragment carries a 32-byte secret. The browser derives two values from it with HKDF and
fixed labels: the age identity (the private key) and the owner token. The server stores the public key and
a hash of the owner token, and nothing that can open a file, sealed or not. There is no vault: an age hybrid
identity is 32 bytes, so it fits in the link. The derivation is a crypto construction: specify it in
FORMAT.md and get approval.

## An optional password (FORMAT.md §1a, D53)

With a password, the keys come from the private link's secret and the password together: Argon2id
(RFC 9106, the second recommended option of §4: 64 MiB, 3 passes, 4 lanes), then HKDF. The server stores
the same two values as without one and never sees the password, so a password adds no stored hash and no
check on the server. Someone holding the private link can still test guesses offline against the public
key; each guess costs one Argon2id. That is why a password of one's own needs at least 12 characters, and
the page offers a random one. Argon2id has the RFC's own vector (§5.3); the derivation is cross-checked
against OpenSSL's Argon2id and HKDF through `node:crypto`.

## No algorithm picker, no signatures

- **No picker** (D5): everyone gets the same suite.
- **No signature algorithm**: nothing in this flow is signed by a known identity. The sender is anonymous,
  and the requester's public key is authenticated through the request link. A signature would add code
  without adding protection.

## What it may say about encryption

- "End-to-end encrypted with post-quantum cryptography: ML-KEM-768 with X25519 (hybrid)."
- If age is adopted: "Files use the open age format. You can decrypt them with the `age` tool."
- **Never**: "military grade", "certified", "compliant", "FIPS validated", "government approved",
  "unbreakable".

## What post-quantum does and does not cover

Say this on the "How it works" page.

- **Covers**: data recorded today cannot be decrypted later by a quantum computer ("harvest now, decrypt
  later"), because every file key is protected by ML-KEM-768 in a hybrid.
- **Does not cover**: a compromised or malicious website serving altered JavaScript. That is the general
  limit of encryption in a web page. Mitigations: open source, reproducible builds, a published build hash,
  Subresource Integrity, a strict CSP, no third-party scripts. **State the limit; do not hide it.**
- **Keys in the browser**: anything running on the origin can read keys kept in browser storage. L5 is
  the control.

## Tests required (Phase 1 exit)

- **Known-answer tests**, each with its source recorded: ML-KEM-768 (FIPS 203 / NIST ACVP), X25519
  (RFC 7748, Project Wycheproof), the hybrid (age's CCTV vectors, or X-Wing's draft vectors), the payload
  AEAD (RFC 8439 or Wycheproof). A part with no external vectors is cross-checked against a second
  independent implementation and never called "verified".
- **Interoperability**, if age: app-produced files decrypt with the `age` CLI, and the reverse.
- **Round trips at real sizes**: 1 byte, 64 KiB minus one, exactly 64 KiB, 64 KiB plus one, a multi-part
  file, and 1 GB or more with a flat-memory assertion.
- **Attacks**, each seen failing once against a deliberately broken implementation: flip a bit in any
  chunk; drop the last chunk; swap two chunks; splice in a chunk from another file; alter the header; use
  the wrong key.

## Before launch

**An outside security review of the format, the key derivation (with the password, §1a) and the crypto code, including typage and
`@noble/post-quantum` as shipped.** Not paid for before launch: the operator applies for a free one, and
the FAQ says none has been done (D51). Any cost goes to the operator first (CLAUDE.md §3).
