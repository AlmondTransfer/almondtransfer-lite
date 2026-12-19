"""Extracts the known-answer vectors the crypto tests use from the RFC text files, into rfc.json.

Usage: python3 extract-rfc.py <dir with rfc5869.txt rfc4231.txt rfc6234.txt rfc8439.txt rfc7748.txt> > rfc.json
Download the files from https://www.rfc-editor.org/rfc/rfcNNNN.txt. Standard library only.
Every value is checked against a length or offset stated in the RFC text, so a parsing slip fails here.
"""

import json
import re
import sys
from pathlib import Path


def lines(directory, number):
    return (Path(directory) / f"rfc{number}.txt").read_text().split("\n")


def section(text, start, end):
    """The lines from the heading `start` up to the heading `end`."""
    first = next(i for i, l in enumerate(text) if l.startswith(start))
    last = next(i for i, l in enumerate(text) if i > first and l.startswith(end))
    return text[first:last]


def fields(block, names, continuation_indent):
    """Reads `Name = hex` fields whose values continue on more-indented lines."""
    out, current = {}, None
    for line in block:
        # "=?": RFC 4231 test case 3 omits the "=" after "Key".
        m = re.match(r"^\s{3}(" + "|".join(map(re.escape, names)) + r")\s*=?\s*(.*)$", line)
        if m:
            current = m.group(1)
            out[current] = m.group(2)
            continue
        if current and re.match(r"^\s{" + str(continuation_indent) + r",}[0-9a-f]", line):
            out[current] += " " + line.strip()
        else:
            current = None
    return out


def hex_value(raw):
    """Hex digits from a field, dropping 0x, comments in parentheses and spaces."""
    return re.sub(r"\([^)]*\)", "", raw).replace("0x", "").replace(" ", "")


def stated_octets(raw):
    m = re.search(r"\((\d+) octets\)", raw)
    return int(m.group(1)) if m else None


def hkdf(directory):
    text = lines(directory, 5869)
    cases = []
    for name, end in [("A.1.", "A.2."), ("A.2.", "A.3."), ("A.3.", "A.4.")]:
        f = fields(section(text, name, end), ["IKM", "salt", "info", "L", "PRK", "OKM"], 10)
        case = {"ref": f"RFC 5869 {name.rstrip('.')}", "L": int(f["L"])}
        for key in ["IKM", "salt", "info", "PRK", "OKM"]:
            value = hex_value(f[key])
            assert len(value) // 2 == stated_octets(f[key]), (name, key)
            case[key.lower()] = value
        assert len(case["okm"]) // 2 == case["L"], name
        cases.append(case)
    return cases


def check_annotation(raw, value, where):
    """RFC 4231 annotates each value with its length, "(20 bytes)", or its text, ("Hi There")."""
    m = re.search(r"\((\d+) bytes\)", raw)
    if m:
        assert len(value) // 2 == int(m.group(1)), where
        return
    texts = re.findall(r'\("((?:[^"]|"(?!\)))*)"\)', raw)
    assert texts, where
    assert bytes.fromhex(value).decode("ascii") == "".join(texts), where


def hmac_sha256(directory):
    text = lines(directory, 4231)
    cases = []
    headings = ["4.2.", "4.3.", "4.4.", "4.5.", "4.6.", "4.7.", "4.8.", "5."]
    for start, end in zip(headings, headings[1:]):
        f = fields(section(text, start, end), ["Key", "Data", "HMAC-SHA-256", "HMAC-SHA-224", "HMAC-SHA-384"], 18)
        key, data, mac = hex_value(f["Key"]), hex_value(f["Data"]), hex_value(f["HMAC-SHA-256"])
        check_annotation(f["Key"], key, start)
        check_annotation(f["Data"], data, start)
        assert len(mac) // 2 in (32, 16), start  # 4.6 is truncated to 128 bits
        cases.append({"ref": f"RFC 4231 {start.rstrip('.')}", "key": key, "data": data, "mac": mac})
    return cases


def sha256(directory):
    text = "\n".join(lines(directory, 6234))
    strings = {
        "TEST1": "abc",
        "TEST2_1": "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq",
        "TEST3": "a",
        "TEST4": "01234567012345670123456701234567" * 2,
    }
    # Confirm each string as the RFC defines it, then read its SHA256 entry from the test driver.
    assert '#define TEST1    "abc"' in text
    assert '"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"' in text
    assert '#define TEST3    "a"' in text
    assert text.count('"01234567012345670123456701234567"') == 2
    block = text[text.index('{ "SHA256", SHA256, SHA256HashSize,'):]
    cases = []
    for name, value in strings.items():
        m = re.search(r"\{ " + name + r", length\(" + name + r"\), (\d+), 0, 0, ((?:\"[0-9A-F]+\"\s*)+)\}", block)
        assert m, name
        digest = "".join(re.findall(r"[0-9A-F]+", m.group(2))).lower()
        assert len(digest) == 64, name
        cases.append({"ref": f"RFC 6234 8.5 {name}", "text": value, "repeat": int(m.group(1)), "digest": digest})
    return cases


def hexdump(block, label):
    """Bytes from an RFC 8439 hex dump that follows a line starting with `label`."""
    start = next(i for i, l in enumerate(block) if l.strip().startswith(label))
    out = []
    for line in block[start + 1 :]:
        m = re.match(r"^\s*(\d{3})  ((?:[0-9a-f]{2} ?){1,16})", line)
        if not m:
            break
        assert int(m.group(1)) == len(out), (label, line)  # the offset column
        out += m.group(2).split()
    return "".join(out)


def colon_hex(block, label):
    start = next(i for i, l in enumerate(block) if l.strip().startswith(label))
    return block[start + 1].strip().replace(":", "")


def chacha20poly1305(directory):
    text = lines(directory, 8439)
    a = section(text, "2.8.2.", "3.  ")
    vector1 = {
        "ref": "RFC 8439 2.8.2",
        "key": hexdump(a, "Key:"),
        "nonce": hexdump(a, "32-bit fixed-common part:") + hexdump(a, "IV:"),
        "aad": hexdump(a, "AAD:"),
        "plaintext": hexdump(a, "Plaintext:"),
        "ciphertext": hexdump(a, "Ciphertext:"),
        "tag": colon_hex(a, "Tag:"),
    }
    b = section(text, "A.5.", "Appendix B.")
    vector2 = {
        "ref": "RFC 8439 A.5",
        "key": hexdump(b, "The ChaCha20 Key"),
        "nonce": hexdump(b, "The nonce:"),
        "aad": hexdump(b, "The AAD:"),
        "plaintext": hexdump(b, "Plaintext::"),
        "ciphertext": hexdump(b, "Ciphertext:"),
        "tag": hexdump(b, "Received Tag:"),
    }
    for v in (vector1, vector2):
        assert len(v["key"]) == 64 and len(v["nonce"]) == 24 and len(v["tag"]) == 32, v["ref"]
        assert len(v["plaintext"]) == len(v["ciphertext"]), v["ref"]
    assert bytes.fromhex(vector1["plaintext"]).startswith(b"Ladies and Gentlemen")
    assert bytes.fromhex(vector2["plaintext"]).startswith(b"Internet-Drafts")
    return [vector1, vector2]


def x25519_reference(k, u):
    """RFC 7748 section 5, transcribed from its pseudo-code: an independent check of the parsed outputs."""
    p, a24 = 2**255 - 19, 121665
    k = bytearray(k)
    k[0] &= 248
    k[31] &= 127
    k[31] |= 64
    k = int.from_bytes(k, "little")
    x1 = int.from_bytes(u, "little") & ((1 << 255) - 1)
    x2, z2, x3, z3, swap = 1, 0, x1, 1, 0
    for t in reversed(range(255)):
        k_t = (k >> t) & 1
        swap ^= k_t
        if swap:
            x2, x3, z2, z3 = x3, x2, z3, z2
        swap = k_t
        A, B = (x2 + z2) % p, (x2 - z2) % p
        AA, BB = A * A % p, B * B % p
        E = (AA - BB) % p
        C, D = (x3 + z3) % p, (x3 - z3) % p
        DA, CB = D * A % p, C * B % p
        x3, z3 = (DA + CB) ** 2 % p, x1 * (DA - CB) ** 2 % p
        x2, z2 = AA * BB % p, E * (AA + a24 * E) % p
    if swap:
        x2, z2 = x3, z3
    return (x2 * pow(z2, p - 2, p) % p).to_bytes(32, "little")


def labelled(block, label, lines_after=1):
    """The value on the lines after a line that starts with `label`."""
    start = next(i for i, l in enumerate(block) if l.strip().startswith(label))
    return "".join(l.strip() for l in block[start + 1 : start + 1 + lines_after])


def x25519(directory):
    text = lines(directory, 7748)
    block = section(text, "5.2.", "6.  ")
    starts = [i for i, l in enumerate(block) if l.strip() == "Input scalar:"]
    cases = []
    for n, start in enumerate(starts[:2]):  # the first two are X25519, the rest X448
        b = block[start:]
        scalar, u, out = labelled(b, "Input scalar:"), labelled(b, "Input u-coordinate:"), labelled(b, "Output u-coordinate:")
        assert len(scalar) == len(u) == len(out) == 64, n
        clamped = bytearray(bytes.fromhex(scalar))
        clamped[0] &= 248
        clamped[31] &= 127
        clamped[31] |= 64
        assert int(labelled(b, "Input scalar as a number (base 10):", 2)) == int.from_bytes(clamped, "little"), n
        masked = int.from_bytes(bytes.fromhex(u), "little") & ((1 << 255) - 1)
        assert int(labelled(b, "Input u-coordinate as a number (base 10):", 2)) == masked, n
        assert x25519_reference(bytes.fromhex(scalar), bytes.fromhex(u)).hex() == out, n
        cases.append({"ref": f"RFC 7748 5.2 vector {n + 1}", "scalar": scalar, "u": u, "out": out})
    start = labelled(block, "For X25519:")
    assert start == "09" + "00" * 31
    iterated = block[next(i for i, l in enumerate(block) if l.strip() == "X25519:"):]
    for count, label in [(1, "After one iteration:"), (1000, "After 1,000 iterations:")]:
        out = labelled(iterated, label)
        k = u = bytes.fromhex(start)
        for _ in range(count):
            k, u = x25519_reference(k, u), k
        assert k.hex() == out, label
        cases.append({"ref": f"RFC 7748 5.2 {count} iteration(s)", "iterations": count, "out": out})
    # 1,000,000 iterations is left out: it takes minutes.
    dh = section(text, "6.1.", "6.2.")
    v = {key: labelled(dh, label) for key, label in [
        ("a", "Alice's private key, a:"), ("A", "Alice's public key, X25519(a, 9):"),
        ("b", "Bob's private key, b:"), ("B", "Bob's public key, X25519(b, 9):"), ("K", "Their shared secret, K:")]}
    nine = bytes.fromhex(start)
    assert x25519_reference(bytes.fromhex(v["a"]), nine).hex() == v["A"]
    assert x25519_reference(bytes.fromhex(v["b"]), nine).hex() == v["B"]
    assert x25519_reference(bytes.fromhex(v["a"]), bytes.fromhex(v["B"])).hex() == v["K"]
    cases.append({"ref": "RFC 7748 6.1", **v})
    return cases


if __name__ == "__main__":
    d = sys.argv[1]
    print(json.dumps({
        "source": "Extracted by extract-rfc.py from the RFC text files at rfc-editor.org.",
        "hkdfSha256": hkdf(d),
        "hmacSha256": hmac_sha256(d),
        "sha256": sha256(d),
        "chacha20poly1305": chacha20poly1305(d),
        "x25519": x25519(d),
    }, indent=2))
