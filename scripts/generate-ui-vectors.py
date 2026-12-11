#!/usr/bin/env python3
"""Regenerate test/vectors/erc2429-ui.json with Python 3 and Foundry's cast."""

import json
import subprocess
from pathlib import Path


# Public default Anvil mnemonic. These addresses and signatures are test data.
MNEMONIC = "test test test test test test test test test test test junk"
OUTPUT = Path(__file__).resolve().parents[1] / "test/vectors/erc2429-ui.json"


def cast(*args):
    return subprocess.check_output(["cast", *args], text=True).strip()


def digest(*hex_fields):
    packed = "".join(value.removeprefix("0x") for value in hex_fields)
    return cast("keccak", "0x" + packed)


def word(value):
    return "0x" + value.to_bytes(32, "big").hex()


def build():
    chain_id, nonce = 31337, 0
    recovery = "0x0000000000000000000000000000000000002429"
    account, new_owner = "0x" + "11" * 20, "0x" + "22" * 20
    secret = "0x" + bytes(range(32)).hex()
    private = digest(secret)
    execute = digest(private, recovery, word(nonce))
    reveal = digest(execute)
    calldata = cast("calldata", "recover(address)", new_owner)
    guardians = []
    for index in (1, 2, 3):
        address = cast("wallet", "address", "--mnemonic", MNEMONIC, "--mnemonic-index", str(index))
        is_ens = index == 3
        ens_node = cast("namehash", "carol.eth") if is_ens else word(0)
        leaf = digest("0x01", ens_node) if is_ens else digest("0x00", word(int(address, 16)))
        weight = 50 * 10**18
        approval = digest(leaf, reveal, account, calldata)
        guardian = {
            "kind": "ens" if is_ens else "address",
            "address": address,
            **({"ensName": "carol.eth"} if is_ens else {}),
            "ensNode": ens_node,
            "weight": str(weight),
            "leafHash": leaf,
            "treeLeaf": digest(leaf, word(weight)),
            "approveHash": approval,
            "signingHash": digest("0x1900", recovery, word(chain_id), approval, ens_node),
        }
        guardians.append(guardian)

    first, second, third = (g["treeLeaf"] for g in guardians)
    root = digest(digest(first, second), third)
    signature = cast("wallet", "sign", "--no-hash", guardians[2]["signingHash"],
                     "--mnemonic", MNEMONIC, "--mnemonic-index", "3")
    return {
        "chainId": chain_id,
        "recoveryContract": recovery,
        "account": account,
        "setupNonce": str(nonce),
        "newOwner": new_owner,
        "userSecretData": secret,
        "calldata": calldata,
        "privateHash": private,
        "executeHash": execute,
        "partialReveal": reveal,
        "merkleRoot": root,
        "publicHash": digest(reveal, digest(root)),
        "guardians": guardians,
        # Values 0 and 1 are disclosed leaves, 2 is the proof, 3 is the first parent.
        "multiproof": {"selected": [True, False, True], "proofs": [second], "indexes": [0, 2, 3, 1]},
        "signature": {"guardianIndex": 2, "bytes": signature},
    }


if __name__ == "__main__":
    OUTPUT.write_text(json.dumps(build(), indent=2) + "\n", encoding="utf-8")
