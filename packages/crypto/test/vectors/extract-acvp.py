"""Extracts the ML-KEM-768 known-answer vectors from NIST's ACVP server files, into mlkem768.json.

Usage: python3 extract-acvp.py <commit> <keyGen internalProjection.json> <encapDecap internalProjection.json>
The files are gen-val/json-files/ML-KEM-{keyGen,encapDecap}-FIPS203/internalProjection.json in
https://github.com/usnistgov/ACVP-Server at <commit>. Standard library only.

Only the ML-KEM-768 groups are kept. Outputs over 64 bytes (ek, dk, c) are stored as their SHA-256 to
keep the fixture small; inputs are stored whole. decapsulationKeyCheck is left out: the app never loads
an ML-KEM decapsulation key, it derives one from the identity's seed.
"""

import hashlib
import json
import sys

K = {"d": 32, "z": 32, "m": 32, "k": 32, "ek": 1184, "dk": 2400, "c": 1088}


def load(path, mode):
    data = json.load(open(path))
    assert (data["algorithm"], data["mode"], data["revision"]) == ("ML-KEM", mode, "FIPS203"), path
    raw = open(path, "rb").read()
    return data, hashlib.sha256(raw).hexdigest()


def group(data, function):
    found = [g for g in data["testGroups"] if g["parameterSet"] == "ML-KEM-768" and g.get("function", function) == function]
    assert len(found) == 1, function
    tests = found[0]["tests"]
    for t in tests:
        for key, length in K.items():
            if key in t:
                t[key] = t[key].lower()  # ACVP writes hex in upper case
                assert len(bytes.fromhex(t[key])) == length, (function, t["tcId"], key)
    assert len({t["tcId"] for t in tests}) == len(tests)
    return tests


def sha256(value):
    return hashlib.sha256(bytes.fromhex(value)).hexdigest()


def check_dk(t):
    """FIPS 203: dk = dkPKE || ek || H(ek) || z, with H = SHA3-256. A parsing check, independent of noble."""
    dk = bytes.fromhex(t["dk"])
    ek = dk[1152:2336]
    assert hashlib.sha3_256(ek).digest() == dk[2336:2368], t["tcId"]
    if "ek" in t:
        assert ek.hex() == t["ek"], t["tcId"]
    if "z" in t:
        assert dk[2368:].hex() == t["z"], t["tcId"]


commit, keygen_path, encap_path = sys.argv[1:]
keygen, keygen_sha = load(keygen_path, "keyGen")
encap, encap_sha = load(encap_path, "encapDecap")

keygen_cases = group(keygen, None)
for t in keygen_cases:
    check_dk(t)
decaps = group(encap, "decapsulation")
for t in decaps:
    check_dk(t)
out = {
    "source": f"NIST ACVP-Server commit {commit}, gen-val/json-files: "
    f"ML-KEM-keyGen-FIPS203/internalProjection.json (SHA-256 {keygen_sha}, vsId {keygen['vsId']}) and "
    f"ML-KEM-encapDecap-FIPS203/internalProjection.json (SHA-256 {encap_sha}, vsId {encap['vsId']}, "
    f"isSample {str(encap['isSample']).lower()}). Extracted by extract-acvp.py; ML-KEM-768 only.",
    "keyGen": [{"tcId": t["tcId"], "d": t["d"], "z": t["z"], "ekSha256": sha256(t["ek"]), "dkSha256": sha256(t["dk"])} for t in keygen_cases],
    "encapsulation": [{"tcId": t["tcId"], "ek": t["ek"], "m": t["m"], "cSha256": sha256(t["c"]), "k": t["k"]} for t in group(encap, "encapsulation")],
    "decapsulation": [{"tcId": t["tcId"], "dk": t["dk"], "c": t["c"], "k": t["k"], "reason": t["reason"]} for t in decaps],
    "encapsulationKeyCheck": [{"tcId": t["tcId"], "ek": t["ek"], "valid": t["testPassed"], "reason": t["reason"]} for t in group(encap, "encapsulationKeyCheck")],
}
assert [len(out[k]) for k in ["keyGen", "encapsulation", "decapsulation", "encapsulationKeyCheck"]] == [25, 25, 10, 10]
assert {c["valid"] for c in out["encapsulationKeyCheck"]} == {True, False}
assert {c["reason"] for c in out["decapsulation"]} == {"valid decapsulation", "modified ciphertext"}
print(json.dumps(out, indent=1))
