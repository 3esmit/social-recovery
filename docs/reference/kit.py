"""SMR1 encrypted kit example. Run python3 -B docs/reference/kit.py from the repository root.

Use one freshly generated kit per policy key. Copy its bytes for additional backups.
Chain context and the expected commitment come from the account, outside the kit.
"""
import json
from pathlib import Path
import secrets
import struct

from Cryptodome.Cipher import ChaCha20_Poly1305

from vectors import (Guardian, SLOTS, argon_master, expect_error, fixed, policy_commit, policy_scope,
                     sha, tree_levels, uint, validate_policy)


MAGIC = b"SMR1"
SLOT = struct.Struct(">BB20sH32s")
CONTACT_LENGTH_AT = 4 + SLOTS * SLOT.size


def validate(guardians, threshold, hints):
    validate_policy(guardians, threshold)
    slot_names = {str(g.slot) for g in guardians}
    if not isinstance(hints, dict):
        raise ValueError("invalid contact hints")
    for key, value in hints.items():
        if key not in slot_names or not isinstance(value, str):
            raise ValueError("invalid contact hint")
        value.encode("utf-8", errors="strict")  # Reject lone surrogates, including JSON escapes.


def pack(guardians, threshold, hints):
    validate(guardians, threshold, hints)
    slots = [bytes(SLOT.size)] * SLOTS
    for g in guardians:
        slots[g.slot] = SLOT.pack(1, g.kind, g.address, g.weight, g.blind)
    contacts = json.dumps(hints, ensure_ascii=False).encode("utf-8") if hints else b""
    return uint(threshold, 4) + b"".join(slots) + uint(len(contacts), 4) + contacts


def unique_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate JSON key")
        result[key] = value
    return result


def unpack(data):
    if len(data) < CONTACT_LENGTH_AT + 4:
        raise ValueError("truncated kit")
    threshold = int.from_bytes(data[:4], "big")
    guardians = []
    for i in range(SLOTS):
        start = 4 + i * SLOT.size
        slot = data[start:start + SLOT.size]
        if slot == bytes(SLOT.size):
            continue
        occupied, kind, address, weight, blind = SLOT.unpack(slot)
        if occupied != 1:
            raise ValueError("invalid occupancy marker")
        guardians.append(Guardian(i, kind, address, weight, blind))
    start = CONTACT_LENGTH_AT + 4
    length = int.from_bytes(data[CONTACT_LENGTH_AT:start], "big")
    if start + length > len(data) or any(data[start + length:]):
        raise ValueError("invalid contact length or padding")
    contacts = data[start:start + length].decode("utf-8")
    hints = json.loads(contacts, object_pairs_hook=unique_keys) if length else {}
    validate(guardians, threshold, hints)
    if length and not hints:
        raise ValueError("empty contact hints require zero length")
    return guardians, threshold, hints


def kit_cipher(master, scope, commitment, nonce):
    key = sha(7, fixed(master, 32), fixed(scope, 32))
    if not any(fixed(commitment, 32)):
        raise ValueError("empty policy commitment")
    cipher = ChaCha20_Poly1305.new(key=key, nonce=fixed(nonce, 12))
    cipher.update(MAGIC + scope + commitment)
    return cipher


def wrap(data, master, scope, commitment):
    nonce = secrets.token_bytes(12)
    cipher = kit_cipher(master, scope, commitment, nonce)
    ciphertext, tag = cipher.encrypt_and_digest(data)
    return MAGIC + nonce + ciphertext + tag


def restore(kit, password, salt, scope, commitment):
    if kit[:4] != MAGIC or len(kit) < 4 + 12 + (CONTACT_LENGTH_AT + 4) + 16:
        raise ValueError("invalid kit envelope")
    master = argon_master(password, salt)
    cipher = kit_cipher(master, scope, commitment, kit[4:16])
    data = cipher.decrypt_and_verify(kit[16:-16], kit[-16:])
    guardians, threshold, hints = unpack(data)
    root = tree_levels(guardians)[-1][0]
    if policy_commit(scope, sha(8, master), root, threshold) != commitment:
        raise ValueError("kit differs from expected policy")
    return guardians, threshold, hints


def example():
    def raw(hex_value):
        return bytes.fromhex(hex_value.removeprefix("0x"))

    def fixture_guardians(policy):
        return [Guardian(g["slot"], g["kind"], raw(g["address"]), g["weight"], raw(g["blind"]))
                for g in policy["guardians"]]

    v = json.loads(Path(__file__).with_name("vectors.json").read_text())
    guardians = fixture_guardians(v)
    salt, commitment = raw(v["salt"]), raw(v["commitment"])
    scope = policy_scope(v["chainId"], raw(v["account"]), raw(v["module"]), v["epoch"], salt)
    password = v["password"]
    master = argon_master(password, salt)
    threshold, hints = v["threshold"], {"17": "work contact"}
    data = pack(guardians, threshold, hints)
    kit = wrap(data + bytes(13), master, scope, commitment)
    assert restore(kit, password, salt, scope, commitment) == (guardians, threshold, hints)

    # Active data come from trusted chain state. The separately backed-up prospective kit
    # is checked against the successor fields BEFORE asking guardians to sign them.
    proposal = v["nextPolicy"]
    next_guardians = fixture_guardians(proposal)
    next_salt, next_commit = raw(v["request"]["nextSalt"]), raw(v["request"]["nextCommitment"])
    next_scope = policy_scope(v["chainId"], raw(v["account"]), raw(v["module"]), v["epoch"] + 1, next_salt)
    assert next_scope == raw(proposal["scope"])
    next_plaintext = pack(next_guardians, proposal["threshold"], {})
    next_kit = wrap(next_plaintext, argon_master(proposal["password"], next_salt), next_scope, next_commit)
    assert restore(next_kit, proposal["password"], next_salt, next_scope, next_commit) == (
        next_guardians, proposal["threshold"], {})
    expect_error(restore, kit, password, salt, next_scope, next_commit)

    tampered = kit[:-1] + bytes([kit[-1] ^ 1])
    expect_error(restore, tampered, password, salt, scope, commitment)
    expect_error(restore, kit, "wrong password", salt, scope, commitment)
    expect_error(restore, kit, password, salt, bytes(32), commitment)
    expect_error(restore, kit, password, salt, scope, next_commit)
    expect_error(restore, kit, password, salt, scope, bytes(32))
    expect_error(kit_cipher, master, scope[:-1], commitment, bytes(12))
    expect_error(kit_cipher, master, scope, commitment + b"\0", bytes(12))

    # Authenticated plaintext can still be malformed or contradict the onchain policy.
    wrong_threshold = wrap(uint(threshold - 1, 4) + data[4:], master, scope, commitment)
    expect_error(restore, wrong_threshold, password, salt, scope, commitment)
    duplicate = bytearray(data)
    first = 4 + guardians[0].slot * SLOT.size
    duplicate[4:4 + SLOT.size] = data[first:first + SLOT.size]
    expect_error(unpack, bytes(duplicate))
    expect_error(unpack, data + b"\x01")
    expect_error(unpack, uint(0xffffffff, 4) + data[4:])
    expect_error(pack, guardians, threshold, {"017": "work contact"})
    empty_hints = data[:CONTACT_LENGTH_AT]
    assert unpack(empty_hints + uint(0, 4)) == (guardians, threshold, {})
    expect_error(unpack, empty_hints + uint(2, 4) + b"{}")
    expect_error(unpack, empty_hints + uint(4, 4) + b"{")
    expect_error(restore, kit[:31], password, salt, scope, commitment)
    for invalid in (br'{"17":"\ud800"}', b'{"17":"a","17":"b"}'):
        expect_error(unpack, empty_hints + uint(len(invalid), 4) + invalid)
    expect_error(pack, guardians, threshold, {"17": "\udfff"})
    paired = br'{"17":"\ud83d\ude00"}'
    assert unpack(empty_hints + uint(len(paired), 4) + paired)[2] == {"17": "\U0001f600"}
    print("SMR1 active and prospective kit round trips, commitment checks, and rejection cases passed.")


if __name__ == "__main__":
    example()
