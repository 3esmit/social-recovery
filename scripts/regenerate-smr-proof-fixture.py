#!/usr/bin/env python3
"""Regenerate the public recovery fixture with Foundry cast and the reference Python dependencies.

Run scripts/zk-build.sh first, then python3 -B scripts/regenerate-smr-proof-fixture.py.
Use --witness-only FILE [--count N] to export the Noir inputs for testing or measurement.
All passwords, private keys, salts and blinds in this script are public test values.
"""

import argparse
from dataclasses import replace
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / "docs/reference"))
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
FIXTURE = REPO / "test/fixtures/smr-recovery.json"


def cast(*args):
    return subprocess.check_output(["cast", *args], text=True).strip()


def test_key(index):
    return hex0x(uint(index + 1, 32))


def blind(slot, epoch):
    return hashlib.sha256(b"public SMR test blind" + bytes([slot, epoch])).digest()


def make_guardian(index):
    # The second signer is an SMRDemoAccount whose managed owner holds test key 2.
    kind = int(index == 1)
    address = GUARDIAN_WALLET if kind else bytes.fromhex(cast("wallet", "address", "--private-key", test_key(index))[2:])
    slot = (17 * index + 3) % 64
    return Guardian(slot, kind, address, 3 + 2 * index, blind(slot, 1))


def encode_row(guardian, siblings):
    return {
        "slot": guardian.slot, "kind": guardian.kind, "address": list(guardian.address),
        "weight": guardian.weight, "blind": list(guardian.blind),
        "siblings": [list(node) for node in siblings],
    }


def witness_and_request(count):
    # One undisclosed guardian keeps even the 1-row case a proper subset.
    roster = [make_guardian(i) for i in range(count + 1)]
    selected = sorted(roster[:count], key=lambda g: g.address)
    signing_keys = {g.address: test_key(i) for i, g in enumerate(roster)}
    threshold = sum(g.weight for g in selected)
    scope = policy_scope(CHAIN, ACCOUNT, MODULE, 1, SALT)
    key = sha(8, argon_master("public recovery fixture password", SALT))
    levels = tree_levels(roster, threshold)
    root = levels[-1][0]
    commitment = policy_commit(scope, key, root, threshold)
    paths = [merkle_path(levels, g.slot) for g in selected]
    check_members(selected, paths, root, threshold)

    next_roster = [replace(g, blind=blind(g.slot, 2)) for g in roster]
    next_key = sha(8, argon_master("public successor fixture password", NEXT_SALT))
    next_scope = policy_scope(CHAIN, ACCOUNT, MODULE, 2, NEXT_SALT)
    next_root = tree_levels(next_roster, threshold)[-1][0]
    next_commitment = policy_commit(next_scope, next_key, next_root, threshold)
    req = Request(ACCOUNT, 1, 0, uint(0xB0B, 20), next_commitment, NEXT_SALT, 2**48 - 1)

    digest = req.digest(domain_hash(CHAIN, MODULE))
    signers = signers_hash(selected)
    tag = sha(6, scope, key, root, digest, signers)
    limbs = [str(int.from_bytes(part, "big")) for value in (scope, commitment, digest, signers, tag)
             for part in (value[:16], value[16:])]
    rows = [encode_row(g, path) for g, path in zip(selected, paths)]
    empty = Guardian(0, 0, bytes(20), 0, bytes(32))
    rows.extend(encode_row(empty, [bytes(32)] * 6) for _ in range(16 - count))
    witness = {"limbs": limbs, "key": list(key), "root": list(root), "threshold": threshold,
               "count": count, "rows": rows}

    approvals = []
    for g in selected:
        bound = keccak256(b"\x19\x00" + g.address + uint(CHAIN, 32) + digest) if g.kind == 1 else digest
        signature = cast("wallet", "sign", "--no-hash", "--private-key", signing_keys[g.address], hex0x(bound))
        approvals.append({"kind": g.kind, "signer": hex0x(g.address), "signature": signature})

    fixture = {
        "chainId": CHAIN, "module": hex0x(MODULE), "account": hex0x(ACCOUNT),
        "guardianWallet": hex0x(GUARDIAN_WALLET), "salt": hex0x(SALT), "commitment": hex0x(commitment),
        "request": {"account": hex0x(ACCOUNT), "epoch": req.epoch, "nonce": req.nonce,
                    "newOwner": hex0x(req.new_owner), "nextCommitment": hex0x(req.next_commit),
                    "nextSalt": hex0x(req.next_salt), "validUntil": req.valid_until},
        "approvals": approvals, "digest": hex0x(digest), "tag": hex0x(tag), "publicInputs": limbs,
    }
    return witness, fixture


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--witness-only", type=Path, metavar="FILE")
    parser.add_argument("--count", type=int, choices=range(1, 17), default=2)
    args = parser.parse_args()
    if args.count != 2 and not args.witness_only:
        parser.error("--count requires --witness-only")
    witness, fixture = witness_and_request(args.count)
    if args.witness_only:
        args.witness_only.write_text(json.dumps(witness) + "\n")
        return

    with tempfile.TemporaryDirectory() as temp:
        tmp = Path(temp)
        witness_file = tmp / "witness.json"
        witness_file.write_text(json.dumps(witness))
        output_dir = tmp / "output"
        subprocess.run([REPO / "scripts/zk-prove.sh", witness_file, output_dir], check=True)
        expected = b"".join(uint(int(limb), 32) for limb in fixture["publicInputs"])
        if (output_dir / "public_inputs").read_bytes() != expected:
            raise ValueError("prover public inputs differ from the reference encoding")
        fixture["proof"] = hex0x((output_dir / "proof").read_bytes())
    FIXTURE.parent.mkdir(parents=True, exist_ok=True)
    FIXTURE.write_text(json.dumps(fixture, indent=2) + "\n")
    print(f"Wrote {FIXTURE.relative_to(REPO)}")


if __name__ == "__main__":
    main()
