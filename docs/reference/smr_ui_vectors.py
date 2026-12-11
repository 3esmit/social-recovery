"""Generate test/vectors/smr-ui.json with the reference Python dependencies and Foundry cast.

    python3 -B docs/reference/smr_ui_vectors.py | diff -u test/vectors/smr-ui.json -

The public example uses the EIP's illustrative signer addresses. The synthetic signature
and proof bytes exercise ABI encoding. Executable recovery proofs live in test/fixtures/.
"""
import hashlib
import json
import subprocess
from pathlib import Path

from Cryptodome.Cipher import ChaCha20_Poly1305

import kit
from vectors import Guardian, argon_master, build_vectors, hex0x, sha

RECOVERY = "(address,uint64,uint64,address,bytes32,bytes16,uint48)"
APPROVAL = "(uint8,address,bytes)"


def raw(value):
    return bytes.fromhex(value.removeprefix("0x"))


def add_keys(policy, salt):
    master = argon_master(policy["password"], raw(salt))
    keys = {
        "master": hex0x(master),
        "key": hex0x(sha(8, master)),
        "backupKey": hex0x(sha(7, master, raw(policy["scope"]))),
    }
    for name, value in keys.items():
        if name in policy:
            assert policy[name] == value
    policy.update(keys)


def kit_vector(policy):
    guardians = [
        Guardian(g["slot"], g["kind"], raw(g["address"]), g["weight"], raw(g["blind"]))
        for g in policy["guardians"]
    ]
    hints = {"17": "work contact"}
    padding_bytes = 13
    plaintext = kit.pack(guardians, policy["threshold"], hints) + bytes(padding_bytes)
    hint_start = kit.CONTACT_LENGTH_AT + 4
    scope, commitment = raw(policy["scope"]), raw(policy["commitment"])
    aad = kit.MAGIC + scope + commitment
    # This fixed nonce is exclusively for the published fixture and its public key.
    nonce = bytes.fromhex("000102030405060708090a0b")
    cipher = ChaCha20_Poly1305.new(key=raw(policy["backupKey"]), nonce=nonce)
    cipher.update(aad)
    ciphertext, tag = cipher.encrypt_and_digest(plaintext)
    envelope = kit.MAGIC + nonce + ciphertext + tag
    assert kit.restore(envelope, policy["password"], raw(policy["salt"]), scope, commitment) == (
        guardians, policy["threshold"], hints,
    )
    return {
        "nonce": hex0x(nonce), "aad": hex0x(aad), "hints": hints,
        "hintsUtf8": hex0x(plaintext[hint_start:-padding_bytes]), "paddingBytes": padding_bytes,
        "plaintext": hex0x(plaintext), "plaintextSha256": hex0x(hashlib.sha256(plaintext).digest()),
        "tag": hex0x(tag), "envelope": hex0x(envelope),
        "envelopeSha256": hex0x(hashlib.sha256(envelope).digest()),
    }


def calldata(signature, *args):
    return subprocess.check_output(["cast", "calldata", signature, *args], text=True).strip()


def add_calls(v):
    by_slot = {g["slot"]: g for g in v["guardians"]}
    # Exercise distinct dynamic lengths and ABI padding on each side of a word boundary.
    signatures = [hex0x(bytes(range(64)) + b"\x1b"), "0xc0ffee"]
    approvals = [
        {"kind": by_slot[slot]["kind"], "signer": by_slot[slot]["address"], "signature": sig}
        for slot, sig in zip(v["signersInOrder"], signatures, strict=True)
    ]
    v["approvals"] = approvals
    v["proof"] = hex0x(bytes(range(33)))
    r = v["request"]
    fields = ["account", "epoch", "nonce", "newOwner", "nextCommitment", "nextSalt", "validUntil"]
    request_arg = "(" + ",".join(str(r[name]) for name in fields) + ")"
    approvals_arg = "[" + ",".join(
        f"({a['kind']},{a['signer']},{a['signature']})" for a in approvals
    ) + "]"
    v["calldata"] = {
        "schedule": calldata(f"schedule({RECOVERY},{APPROVAL}[],bytes32,bytes)",
                             request_arg, approvals_arg, v["tag"], v["proof"]),
        "finalize": calldata(f"finalize({RECOVERY})", request_arg),
    }


def build_ui_vectors():
    v = build_vectors()
    assert v == json.loads(Path(__file__).with_name("vectors.json").read_text())
    v["description"] = (
        "Public EIP encoding fixtures. Signature and proof byte strings in the calldata "
        "example are synthetic. See test/fixtures/smr-recovery.json for an executable batch."
    )
    v["kdf"] = {"algorithm": "Argon2id", "version": 19, "memoryKiB": 65536,
                "iterations": 3, "parallelism": 4, "outputBytes": 32}
    add_keys(v, v["salt"])
    add_keys(v["nextPolicy"], v["request"]["nextSalt"])
    v["kit"] = kit_vector(v)
    add_calls(v)
    return v


if __name__ == "__main__":
    print(json.dumps(build_ui_vectors(), ensure_ascii=True, indent=2))
