"""Rebuild vectors.json with Python 3, libargon2 and pycryptodomex.

From the repository root: python3 -B docs/reference/vectors.py | diff -u docs/reference/vectors.json -
All secrets, blinds and addresses below are public test fixtures.
"""

import ctypes
import ctypes.util
from dataclasses import dataclass, replace
import hashlib
import json
import unicodedata

from Cryptodome.Hash import keccak


DOMAIN_TYPE = "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
RECOVERY_TYPE = (
    "Recovery(address account,uint64 epoch,uint64 nonce,address newOwner,"
    "bytes32 nextCommitment,bytes16 nextSalt,uint48 validUntil)"
)
SLOTS = 64


def uint(value, size):
    if type(value) is not int or not 0 <= value < 1 << (8 * size):
        raise ValueError(f"value is outside uint{8 * size}")
    return value.to_bytes(size, "big")


def fixed(value, size):
    if not isinstance(value, bytes) or len(value) != size:
        raise ValueError(f"expected {size} bytes")
    return value


def sha(tag, *fields):
    return hashlib.sha256(bytes([tag]) + b"".join(fields)).digest()


def keccak256(data):
    return keccak.new(digest_bits=256, data=data).digest()


def hex0x(data):
    return "0x" + data.hex()


def argon_master(password, salt):
    if not isinstance(password, str) or not password:
        raise ValueError("password must be nonempty Unicode text")
    if not isinstance(salt, bytes) or len(salt) != 16 or not any(salt):
        raise ValueError("salt must be 16 bytes and nonzero")
    password_bytes = unicodedata.normalize("NFC", password).encode("utf-8")
    lib = ctypes.CDLL(ctypes.util.find_library("argon2"))
    u32, ptr, size = ctypes.c_uint32, ctypes.c_void_p, ctypes.c_size_t
    fn = lib.argon2_hash
    fn.argtypes = [u32, u32, u32, ptr, size, ptr, size, ptr, size, ptr, size,
                   ctypes.c_int, u32]
    fn.restype = ctypes.c_int
    out = ctypes.create_string_buffer(32)
    # argon2_hash accepts an explicit version. Argon2_id=2, version 1.3=0x13.
    result = fn(3, 65536, 4, password_bytes, len(password_bytes), salt, len(salt),
                out, len(out), None, 0, 2, 0x13)
    if result != 0:
        raise RuntimeError(f"argon2_hash failed ({result})")
    return out.raw


@dataclass(frozen=True)
class Guardian:
    slot: int
    kind: int
    address: bytes
    weight: int
    blind: bytes

    def validate_id(self):
        if type(self.kind) is not int or self.kind not in (0, 1) or not any(fixed(self.address, 20)):
            raise ValueError("invalid signer kind or address")

    def leaf(self):
        self.validate_id()
        return sha(1, uint(self.kind, 1), self.address, uint(self.weight, 2), fixed(self.blind, 32))

    def fields(self):
        return {"slot": self.slot, "kind": self.kind, "address": hex0x(self.address),
                "weight": self.weight, "blind": hex0x(self.blind), "leaf": hex0x(self.leaf())}


def validate_policy(guardians, threshold):
    if not 1 <= len(guardians) <= SLOTS:
        raise ValueError("invalid guardian count")
    if len({g.slot for g in guardians}) != len(guardians):
        raise ValueError("duplicate guardian slot")
    if len({g.address for g in guardians}) != len(guardians):
        raise ValueError("duplicate guardian address")
    for g in guardians:
        g.validate_id()
        if (type(g.slot) is not int or not 0 <= g.slot < SLOTS or type(g.weight) is not int
                or not 1 <= g.weight <= 65535 or len(g.blind) != 32):
            raise ValueError("invalid guardian leaf")
    largest_weights = sorted((g.weight for g in guardians), reverse=True)[:16]
    if type(threshold) is not int or not 1 <= threshold <= sum(largest_weights):
        raise ValueError("unreachable threshold")


def tree_levels(guardians, threshold=1):
    validate_policy(guardians, threshold)
    level = [sha(2)] * SLOTS
    for g in guardians:
        level[g.slot] = g.leaf()
    levels = [level]
    while len(level) > 1:
        level = [sha(3, left, right) for left, right in zip(level[::2], level[1::2])]
        levels.append(level)
    return levels


def merkle_path(levels, slot):
    if type(slot) is not int or not 0 <= slot < SLOTS:
        raise ValueError("invalid Merkle slot")
    path = []
    for level in levels[:-1]:
        path.append(level[slot ^ 1])
        slot >>= 1
    return path


def reconstruct(guardian, path):
    index, node = guardian.slot, guardian.leaf()
    if not 0 <= index < SLOTS or len(path) != 6:
        raise ValueError("invalid slot or path length")
    for sibling in path:
        if len(sibling) != 32:
            raise ValueError("invalid sibling width")
        node = sha(3, sibling, node) if index & 1 else sha(3, node, sibling)
        index >>= 1
    return node


def policy_scope(chain, account, module, epoch, salt):
    return sha(0, uint(chain, 32), fixed(account, 20), fixed(module, 20), uint(epoch, 8), fixed(salt, 16))


def policy_commit(scope, key, root, threshold):
    return sha(4, fixed(scope, 32), fixed(key, 32), fixed(root, 32), uint(threshold, 4))


def signers_hash(active):
    if not 1 <= len(active) <= 16:
        raise ValueError("invalid signer count")
    for g in active:
        g.validate_id()
    if any(a.address >= b.address for a, b in zip(active, active[1:])):
        raise ValueError("signers must have strictly increasing addresses")
    entries = b"".join(uint(g.kind, 1) + g.address for g in active)
    return sha(5, uint(len(active), 1), entries)


def check_members(active, paths, root, threshold):
    signers_hash(active)
    validate_policy(active, threshold)
    if len(paths) != len(active) or any(reconstruct(g, p) != root for g, p in zip(active, paths)):
        raise ValueError("membership mismatch")


def domain_hash(chain, module):
    return keccak256(
        keccak256(DOMAIN_TYPE.encode()) + keccak256(b"Secret Multisig Recovery")
        + keccak256(b"1") + uint(chain, 32) + fixed(module, 20).rjust(32, b"\0")
    )


@dataclass(frozen=True)
class Request:
    account: bytes
    epoch: int
    nonce: int
    new_owner: bytes
    next_commit: bytes
    next_salt: bytes
    valid_until: int

    def struct_hash(self):
        # bytes16 is right-padded. Addresses and unsigned integers are left-padded.
        return keccak256(
            keccak256(RECOVERY_TYPE.encode()) + fixed(self.account, 20).rjust(32, b"\0")
            + uint(self.epoch, 8).rjust(32, b"\0") + uint(self.nonce, 8).rjust(32, b"\0")
            + fixed(self.new_owner, 20).rjust(32, b"\0") + fixed(self.next_commit, 32)
            + fixed(self.next_salt, 16).ljust(32, b"\0") + uint(self.valid_until, 6).rjust(32, b"\0")
        )

    def digest(self, domain):
        return keccak256(b"\x19\x01" + fixed(domain, 32) + self.struct_hash())


def expect_error(function, *args):
    try:
        function(*args)
    except ValueError:
        return
    raise AssertionError(f"{function.__name__} unexpectedly accepted invalid input")


def check_typed_fields(request, domain):
    for name, width in (("epoch", 64), ("nonce", 64), ("valid_until", 48)):
        assert len(replace(request, **{name: (1 << width) - 1}).digest(domain)) == 32
        expect_error(replace(request, **{name: 1 << width}).digest, domain)
        expect_error(replace(request, **{name: -1}).digest, domain)
    for name, width in (("account", 20), ("new_owner", 20), ("next_salt", 16), ("next_commit", 32)):
        for length in (width - 1, width + 1):
            expect_error(replace(request, **{name: bytes(length)}).digest, domain)
    expect_error(request.digest, domain[:-1])


def check_large_policy():
    guardians = [Guardian(i, 0, uint(i + 1, 20), 65535, bytes([i]) * 32) for i in range(17)]
    guardians[0] = replace(guardians[0], weight=1)
    # Only the 16 largest weights count, regardless of enrollment order.
    maximum = 16 * 65535
    levels = tree_levels(guardians, maximum)
    paths = [merkle_path(levels, g.slot) for g in guardians[1:]]
    check_members(guardians[1:], paths, levels[-1][0], maximum)
    expect_error(tree_levels, guardians, maximum + 1)
    expect_error(signers_hash, guardians)


def build_vectors():
    chain, epoch, nonce = 1, 7, 2
    account, module, new_owner = (bytes([x]) * 20 for x in (0x11, 0x22, 0x33))
    salt, next_salt = bytes(range(16)), bytes(range(16, 32))
    password, next_password = " cafe\u0301 friends ", "second example password"
    guardians = [
        Guardian(3, 1, b"\x99" * 20, 5, b"\xc3" * 32),
        Guardian(17, 0, b"\x44" * 20, 3, b"\xa1" * 32),
        Guardian(60, 0, b"\x77" * 20, 2, b"\xb2" * 32),
    ]
    threshold = 8
    master = argon_master(password, salt)
    key = sha(8, master)
    scope = policy_scope(chain, account, module, epoch, salt)
    levels = tree_levels(guardians, threshold)
    root = levels[-1][0]
    commitment = policy_commit(scope, key, root, threshold)

    next_guardians = [replace(g, blind=bytes([i]) * 32) for i, g in enumerate(guardians, 1)]
    next_key = sha(8, argon_master(next_password, next_salt))
    next_scope = policy_scope(chain, account, module, epoch + 1, next_salt)
    next_root = tree_levels(next_guardians, threshold)[-1][0]
    next_commit = policy_commit(next_scope, next_key, next_root, threshold)

    ordered = [guardians[1], guardians[0]]
    paths = [merkle_path(levels, g.slot) for g in ordered]
    signers = signers_hash(ordered)
    request = Request(account, epoch, nonce, new_owner, next_commit, next_salt, 1800000000)
    domain = domain_hash(chain, module)
    digest = request.digest(domain)
    tag = sha(6, scope, key, root, digest, signers)

    expect_error(argon_master, "", salt)
    expect_error(argon_master, "\ud800", salt)
    expect_error(argon_master, password, salt[:-1])
    expect_error(argon_master, password, bytes(16))
    check_typed_fields(request, domain)
    check_large_policy()
    expect_error(policy_scope, chain, account, module, epoch, salt[:-1])
    expect_error(policy_scope, chain, account[:-1], module, epoch, salt)
    expect_error(policy_commit, scope, key, root[:-1], threshold)
    expect_error(domain_hash, chain, module[:-1])
    expect_error(domain_hash, 1 << 256, module)
    expect_error(tree_levels, [guardians[0], replace(guardians[1], slot=guardians[0].slot)])
    expect_error(tree_levels, [guardians[0], replace(guardians[1], address=guardians[0].address)])
    expect_error(tree_levels, guardians, sum(g.weight for g in guardians) + 1)
    expect_error(signers_hash, [replace(ordered[0], address=bytes(20))])
    expect_error(signers_hash, [replace(ordered[0], kind=2)])
    check_members(ordered, paths, root, threshold)  # 3 + 5 = 8 exactly.
    expect_error(check_members, ordered[:1], paths[:1], root, threshold)
    expect_error(check_members, ordered, paths, root, threshold + 1)
    expect_error(check_members, [ordered[0], replace(ordered[0], kind=1)], paths, root, threshold)
    expect_error(check_members, ordered[::-1], paths[::-1], root, threshold)
    expect_error(check_members, [replace(ordered[0], weight=6), ordered[1]], paths, root, threshold)
    expect_error(check_members, [replace(ordered[0], slot=18), ordered[1]], paths, root, threshold)
    # Every signing row needs its own complete path to this policy's root.
    expect_error(check_members, ordered, paths[:1], root, threshold)
    expect_error(check_members, ordered, paths[::-1], root, threshold)
    expect_error(check_members, ordered, [paths[0][::-1], paths[1]], root, threshold)
    assert policy_commit(scope, next_key, root, threshold) != commitment
    assert policy_commit(next_scope, key, root, threshold) != commitment
    assert replace(request, nonce=nonce + 1).digest(domain) != digest
    assert replace(request, new_owner=module).digest(domain) != digest
    assert replace(request, account=module).digest(domain) != digest
    assert replace(request, epoch=epoch + 1).digest(domain) != digest
    assert replace(request, valid_until=request.valid_until - 1).digest(domain) != digest
    assert replace(request, next_commit=commitment).digest(domain) != digest
    assert replace(request, next_salt=salt).digest(domain) != digest
    assert request.digest(domain_hash(2, module)) != digest
    assert request.digest(domain_hash(chain, account)) != digest
    assert sha(6, scope, key, root, digest, signers_hash(ordered[:1])) != tag
    assert sha(6, scope, key, root, replace(request, nonce=3).digest(domain), signers) != tag

    # Separate encoding case: a replacement activates without a recovery, from nonce zero to nonce zero.
    # The epoch-only digest is a substitution check, not a proposed new recovery.
    before = replace(request, nonce=0)
    changed_epoch = replace(before, epoch=epoch + 1)
    assert root != next_root and commitment != next_commit and before.digest(domain) != changed_epoch.digest(domain)
    # Reusing the numeric nonce restores neither the old membership proofs nor their public inputs.
    expect_error(check_members, ordered, paths, next_root, threshold)
    assert policy_commit(next_scope, key, root, threshold) != next_commit

    public_fields = (scope, commitment, digest, signers, tag)
    limbs = [str(int.from_bytes(part, "big")) for field in public_fields
             for part in (field[:16], field[16:])]
    assert b"".join(uint(int(limb), 16) for limb in limbs) == b"".join(public_fields)
    return {
        "description": "Public test fixtures. Signature and SNARK proof bytes are omitted.",
        "chainId": chain, "account": hex0x(account), "module": hex0x(module), "epoch": epoch,
        "salt": hex0x(salt), "password": password,
        "passwordNfcUtf8": hex0x(unicodedata.normalize("NFC", password).encode("utf-8")),
        "master": hex0x(master), "key": hex0x(key), "scope": hex0x(scope),
        "threshold": threshold, "emptyLeaf": hex0x(sha(2)), "guardians": [g.fields() for g in guardians],
        "root": hex0x(root), "commitment": hex0x(commitment),
        "nextPolicy": {"password": next_password, "guardians": [g.fields() for g in next_guardians],
                       "threshold": threshold, "scope": hex0x(next_scope), "root": hex0x(next_root)},
        "request": {"account": hex0x(account), "epoch": epoch, "nonce": nonce,
                    "newOwner": hex0x(new_owner), "nextCommitment": hex0x(next_commit),
                    "nextSalt": hex0x(next_salt), "validUntil": request.valid_until},
        "eip712": {"domainType": DOMAIN_TYPE, "primaryType": RECOVERY_TYPE,
                   "domainSeparator": hex0x(domain), "structHash": hex0x(request.struct_hash()),
                   "digest": hex0x(digest)},
        "signersInOrder": [g.slot for g in ordered], "pathsLeafFirst": [[hex0x(h) for h in p] for p in paths],
        "signersHash": hex0x(signers), "tag": hex0x(tag),
        "publicInputsDecimal": limbs,
        "replacementWithoutRecovery": {
            "nonceBefore": before.nonce, "nonceAfter": changed_epoch.nonce,
            "epochBefore": before.epoch, "epochAfter": changed_epoch.epoch,
            "activeCommitmentBefore": hex0x(commitment), "activeCommitmentAfter": hex0x(next_commit),
            "oldApprovalDigest": hex0x(before.digest(domain)),
            "epochOnlyDigestControl": hex0x(changed_epoch.digest(domain)),
        },
    }


if __name__ == "__main__":
    print(json.dumps(build_vectors(), ensure_ascii=True, indent=2))
