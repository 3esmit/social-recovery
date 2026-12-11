#!/usr/bin/env python3
"""Generate public, signable recovery fixtures with Foundry cast and the reference Python dependencies.

Run scripts/zk-build.sh first. The default regenerates the original two-signer fixture.
Use --case all to regenerate every proof, or --case all --check to compare deterministic
fields and verify the existing proofs. All secrets and keys below are public test data.
"""

import argparse
from dataclasses import dataclass, replace
from functools import cached_property
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / "docs/reference"))
from kit import MAGIC, kit_cipher, pack, restore
from vectors import (
    Guardian, Request, argon_master, check_members, domain_hash, hex0x, keccak256,
    merkle_path, policy_commit, policy_scope, sha, signers_hash, tree_levels, uint,
)

CHAIN = 31337
SALT = bytes(range(16))
NEXT_SALT = bytes(range(16, 32))
# CREATEs from test deployer 0xDE0100 with nonces 1, 2 and 3, respectively.
MODULE = bytes.fromhex("b6fa473f5366582edade52d41d2c5dd1597fcf15")
ACCOUNT = bytes.fromhex("65a7f6dfc1da0f02bec65e71afc55eab7c49eb26")
GUARDIAN_WALLET = bytes.fromhex("3f38408c607533cb8473b48a6b35e6320fbae0ce")
FIXTURES = REPO / "test/fixtures"
CASE_COUNTS = {"baseline": 2, "one": 1, "sixteen": 16}


def cast(*args):
    return subprocess.check_output(["cast", *args], text=True).strip()


def test_key(index):
    return hex0x(uint(index + 1, 32))


def eoa(index):
    return bytes.fromhex(cast("wallet", "address", "--private-key", test_key(index))[2:])


def blind(slot, epoch):
    return hashlib.sha256(b"public SMR test blind" + bytes([slot, epoch])).digest()


def make_guardian(index):
    # The second signer is an SMRDemoAccount whose managed owner holds test key 2.
    kind = int(index == 1)
    address = GUARDIAN_WALLET if kind else eoa(index)
    slot = (17 * index + 3) % 64
    return Guardian(slot, kind, address, 3 + 2 * index, blind(slot, 1))


@dataclass(frozen=True)
class Policy:
    epoch: int
    salt: bytes
    password: str
    guardians: list
    threshold: int

    @cached_property
    def scope(self):
        return policy_scope(CHAIN, ACCOUNT, MODULE, self.epoch, self.salt)

    @cached_property
    def master(self):
        return argon_master(self.password, self.salt)

    @cached_property
    def key(self):
        return sha(8, self.master)

    @cached_property
    def levels(self):
        return tree_levels(self.guardians, self.threshold)

    @cached_property
    def commitment(self):
        return policy_commit(self.scope, self.key, self.levels[-1][0], self.threshold)


def successor(policy, salt, password):
    guardians = [replace(g, blind=blind(g.slot, policy.epoch + 1)) for g in policy.guardians]
    return Policy(policy.epoch + 1, salt, password, guardians, policy.threshold)


def encode_row(guardian, siblings):
    return {
        "slot": guardian.slot, "kind": guardian.kind, "address": list(guardian.address),
        "weight": guardian.weight, "blind": list(guardian.blind), "siblings": [list(node) for node in siblings],
    }


def recovery(policy, next_policy, signing_keys, new_owner, nonce=0, valid_until=2**48 - 1):
    signers = sorted((g for g in policy.guardians if g.address in signing_keys), key=lambda g: g.address)
    if len(signers) != len(signing_keys) or next_policy.epoch != policy.epoch + 1:
        raise ValueError("unmatched signer or successor epoch")
    paths = [merkle_path(policy.levels, g.slot) for g in signers]
    root = policy.levels[-1][0]
    check_members(signers, paths, root, policy.threshold)

    req = Request(ACCOUNT, policy.epoch, nonce, new_owner, next_policy.commitment, next_policy.salt, valid_until)
    digest = req.digest(domain_hash(CHAIN, MODULE))
    signer_hash = signers_hash(signers)
    tag = sha(6, policy.scope, policy.key, root, digest, signer_hash)
    limbs = [str(int.from_bytes(part, "big")) for value in (policy.scope, policy.commitment, digest, signer_hash, tag)
             for part in (value[:16], value[16:])]
    rows = [encode_row(g, path) for g, path in zip(signers, paths)]
    empty = Guardian(0, 0, bytes(20), 0, bytes(32))
    rows.extend(encode_row(empty, [bytes(32)] * 6) for _ in range(16 - len(signers)))
    witness = {"limbs": limbs, "key": list(policy.key), "root": list(root), "threshold": policy.threshold,
               "count": len(signers), "rows": rows}

    approvals = []
    for g in signers:
        bound = keccak256(b"\x19\x00" + g.address + uint(CHAIN, 32) + digest) if g.kind == 1 else digest
        signature = cast("wallet", "sign", "--no-hash", "--private-key", signing_keys[g.address], hex0x(bound))
        approvals.append({"kind": g.kind, "signer": hex0x(g.address), "signature": signature})

    fixture = {
        "chainId": CHAIN, "module": hex0x(MODULE), "account": hex0x(ACCOUNT),
        "guardianWallet": hex0x(GUARDIAN_WALLET), "salt": hex0x(policy.salt), "commitment": hex0x(policy.commitment),
        "request": {"account": hex0x(ACCOUNT), "epoch": req.epoch, "nonce": req.nonce,
                    "newOwner": hex0x(req.new_owner), "nextCommitment": hex0x(req.next_commit),
                    "nextSalt": hex0x(req.next_salt), "validUntil": req.valid_until},
        "approvals": approvals, "digest": hex0x(digest), "tag": hex0x(tag), "publicInputs": limbs,
    }
    return witness, fixture


def initial_policy(count):
    # One undisclosed guardian keeps even the 16-row case a proper subset.
    roster = [make_guardian(i) for i in range(count + 1)]
    selected = roster[:count]
    return (
        Policy(1, SALT, "public recovery fixture password", roster, sum(g.weight for g in selected)),
        {g.address: test_key(i) for i, g in enumerate(selected)},
    )


def witness_and_request(count):
    initial, keys = initial_policy(count)
    next_policy = successor(initial, NEXT_SALT, "public successor fixture password")
    return recovery(initial, next_policy, keys, uint(0xB0B, 20))


def from_successor_kit():
    first, keys = initial_policy(2)
    policy = successor(first, NEXT_SALT, "public successor fixture password")
    signed = json.loads((FIXTURES / "smr-recovery.json").read_text())["request"]
    if hex0x(policy.commitment) != signed["nextCommitment"] or hex0x(policy.salt) != signed["nextSalt"]:
        raise ValueError("kit does not open the first fixture's signed successor")

    # Fixed nonce for this one public fixture key and plaintext. Production uses kit.wrap's random nonce.
    nonce = b"SMR epoch 02"
    ciphertext, tag = kit_cipher(policy.master, policy.scope, policy.commitment, nonce).encrypt_and_digest(
        pack(policy.guardians, policy.threshold, {})
    )
    kit = MAGIC + nonce + ciphertext + tag
    roster, threshold, _ = restore(kit, policy.password, policy.salt, policy.scope,
                                   bytes.fromhex(signed["nextCommitment"][2:]))
    restored = replace(policy, guardians=roster, threshold=threshold)
    final_policy = successor(restored, bytes(range(32, 48)), "public third fixture password")
    witness, fixture = recovery(restored, final_policy, keys, uint(0xB0C, 20))
    fixture["restoredKit"] = hex0x(kit)
    return witness, fixture


def relayer_race():
    # Preserve the EIP's slots, weights, blinds and order, with signable addresses on the local deployment.
    roster = [Guardian(3, 1, GUARDIAN_WALLET, 5, b"\xc3" * 32), Guardian(17, 0, eoa(3), 3, b"\xa1" * 32),
              Guardian(60, 0, eoa(2), 2, b"\xb2" * 32)]
    policy = Policy(7, SALT, " cafe\u0301 friends ", roster, 8)
    next_guardians = [replace(g, blind=uint(i, 1) * 32) for i, g in enumerate(roster, 1)]
    next_policy = Policy(8, NEXT_SALT, "second example password", next_guardians, 8)
    return recovery(policy, next_policy, {roster[0].address: test_key(1), roster[1].address: test_key(3)},
                    b"\x33" * 20, nonce=2, valid_until=1800000000)


def write_or_check(case, witness, fixture, check):
    filename = "smr-recovery.json" if case == "baseline" else f"smr-recovery-{case}.json"
    path = FIXTURES / filename
    expected_inputs = b"".join(uint(int(limb), 32) for limb in fixture["publicInputs"])
    with tempfile.TemporaryDirectory() as temp:
        tmp = Path(temp)
        if check:
            stored = json.loads(path.read_text())
            proof = bytes.fromhex(stored.pop("proof").removeprefix("0x"))
            if stored != fixture:
                raise ValueError(f"deterministic fields differ in {filename}")
            (tmp / "proof").write_bytes(proof)
            (tmp / "inputs").write_bytes(expected_inputs)
            subprocess.run([REPO / ".tools/bin/bb", "verify", "-t", "evm", "-k", REPO / "circuits/recovery/artifacts/vk",
                            "-i", tmp / "inputs", "-p", tmp / "proof"], check=True)
            print(f"Verified {path.relative_to(REPO)}")
            return

        witness_file = tmp / "witness.json"
        witness_file.write_text(json.dumps(witness))
        output_dir = tmp / "output"
        subprocess.run([REPO / "scripts/zk-prove.sh", witness_file, output_dir], check=True)
        if (output_dir / "public_inputs").read_bytes() != expected_inputs:
            raise ValueError("prover public inputs differ from the reference encoding")
        fixture["proof"] = hex0x((output_dir / "proof").read_bytes())
    path.write_text(json.dumps(fixture, indent=2) + "\n")
    print(f"Wrote {path.relative_to(REPO)}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    cases = [*CASE_COUNTS, "successor", "race"]
    parser.add_argument("--case", choices=[*cases, "all"], default="baseline")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--witness-only", type=Path, metavar="FILE")
    mode.add_argument("--check", action="store_true")
    parser.add_argument("--count", type=int, choices=range(1, 17))
    args = parser.parse_args()
    if args.count is not None and (not args.witness_only or args.case != "baseline"):
        parser.error("--count requires --witness-only with the baseline case")
    if args.witness_only and args.case == "all":
        parser.error("--witness-only requires one case")

    for case in cases if args.case == "all" else [args.case]:
        if case == "successor":
            witness, fixture = from_successor_kit()
        elif case == "race":
            witness, fixture = relayer_race()
        else:
            witness, fixture = witness_and_request(args.count or CASE_COUNTS[case])
        if args.witness_only:
            args.witness_only.write_text(json.dumps(witness) + "\n")
        else:
            write_or_check(case, witness, fixture, args.check)


if __name__ == "__main__":
    main()
