"""Independent implementation of the FORMAT.md section 1-2 derivations, for cross-checking ours.

Usage: python3 derivations.py <path to age-keygen> > derivations.json
Standard library only: HKDF from hmac/hashlib (RFC 5869), Bech32 from BIP 173's reference algorithm.
The public key comes from the age command-line tool. These values are a cross-check against a second
implementation, not external test vectors: they are never called "verified".
"""

import hashlib
import hmac
import json
import subprocess
import sys

SALT = b"almondtransfer.app/v1"


def hkdf(ikm, info, length=32, salt=SALT):
    prk = hmac.new(salt, ikm, hashlib.sha256).digest()  # RFC 5869 2.2
    okm, block, counter = b"", b"", 1
    while len(okm) < length:  # RFC 5869 2.3
        block = hmac.new(prk, block + info + bytes([counter]), hashlib.sha256).digest()
        okm += block
        counter += 1
    return okm[:length]


# Self-test against RFC 5869 A.1 before producing anything.
assert hkdf(bytes.fromhex("0b" * 22), bytes.fromhex("f0f1f2f3f4f5f6f7f8f9"), 42,
            bytes.fromhex("000102030405060708090a0b0c")).hex() == (
    "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865")

# BIP 173 Bech32.
CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"


def polymod(values):
    generator = [0x3B6A57B2, 0x26508E6D, 0x1EA119FA, 0x3D4233DD, 0x2A1462B3]
    chk = 1
    for value in values:
        top = chk >> 25
        chk = (chk & 0x1FFFFFF) << 5 ^ value
        for i in range(5):
            chk ^= generator[i] if ((top >> i) & 1) else 0
    return chk


def bech32_encode(hrp, data8):
    acc, bits, data5 = 0, 0, []
    for byte in data8:
        acc = (acc << 8) | byte
        bits += 8
        while bits >= 5:
            bits -= 5
            data5.append((acc >> bits) & 31)
    if bits:
        data5.append((acc << (5 - bits)) & 31)
    expanded = [ord(c) >> 5 for c in hrp] + [0] + [ord(c) & 31 for c in hrp]
    mod = polymod(expanded + data5 + [0] * 6) ^ 1
    checksum = [(mod >> 5 * (5 - i)) & 31 for i in range(6)]
    return hrp + "1" + "".join(CHARSET[d] for d in data5 + checksum)


SECRETS = [
    bytes(32),
    bytes(range(32)),
    bytes.fromhex("8f0c2a5e6b1d4f7a9c3e5b2d1f0a8c6e4b2d9f7a5c3e1b0d8f6a4c2e0b9d7f5a"),
]

if __name__ == "__main__":
    age_keygen = sys.argv[1]
    version = subprocess.run([age_keygen, "--version"], capture_output=True, text=True, check=True).stdout.strip()
    cases = []
    for secret in SECRETS:
        identity = hkdf(secret, b"identity")
        link_key = hkdf(secret, b"request link")
        identity_string = bech32_encode("age-secret-key-pq-", identity).upper()
        recipient = subprocess.run([age_keygen, "-y"], input=identity_string + "\n", capture_output=True,
                                   text=True, check=True).stdout.strip()
        cases.append({
            "secret": secret.hex(),
            "identity": identity.hex(),
            "identityString": identity_string,
            "recipient": recipient,
            "ownerToken": hkdf(secret, b"owner token").hex(),
            "linkKey": link_key.hex(),
            "noteKey": hkdf(link_key, b"note").hex(),
            "uploadKey": hkdf(link_key, b"upload").hex(),
        })
    print(json.dumps({
        "source": f"derivations.py (Python standard library) and age-keygen {version}. A cross-check, not external vectors.",
        "cases": cases,
    }, indent=2))
