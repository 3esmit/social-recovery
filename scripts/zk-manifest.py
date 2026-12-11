#!/usr/bin/env python3
"""Generate or check the content-addressed prover manifest for the local integration fixture."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
PROJECT = ROOT / "circuits/recovery"
ARTIFACT = PROJECT / "artifacts/recovery.json"
VK = PROJECT / "artifacts/vk"
GENERATED = ROOT / "src/verifiers/generated/HonkVerifier.sol"
GENERATED_ADDRESS = "0x91c52A60a187A9bCc7397e07D91E3468cCf9aF34"
ADAPTER_ADDRESS = "0xB9113b54C914Ea47A6C8d8272964744a4A8F9809"
MODULE_ADDRESS = "0xb6fA473F5366582EdadE52d41D2c5DD1597fcF15"
UPSTREAM = "https://github.com/AztecProtocol/aztec-packages/blob/v6.1.0/barretenberg/cpp/src/barretenberg"
CRS_URL = "https://crs.aztec-cdn.foundation"
G1_SHA256 = "f767d001dd244d42bb3863f0edc7644356ba33c662fe4fe6fb98793f8b918bd4"
G2_SHA256 = "01797bfc4de5a96f0e516a9ea4537d18786dc30cb991aca4274c95822b69c32f"


def artifact_info(path):
    data = path.read_bytes()
    return {"path": path.relative_to(ROOT).as_posix(), "bytes": len(data),
            "sha256": hashlib.sha256(data).hexdigest()}


def foundry_artifact(name):
    return json.loads((ROOT / "out" / (name + ".sol") / (name + ".json")).read_bytes())


def solidity_settings(artifact):
    metadata = artifact["metadata"]
    settings = metadata["settings"]
    return {"compiler": metadata["compiler"]["version"], "optimizer": settings["optimizer"],
            "evmVersion": settings["evmVersion"], "viaIR": settings.get("viaIR", False),
            "metadata": settings["metadata"]}


def local_deployment(generated, adapter):
    # Execute the adapter constructor so its embedded target address and code hash
    # appear in the runtime. The uninstantiated solc template has zero placeholders.
    with tempfile.TemporaryDirectory() as temp:
        ipc = Path(temp) / "anvil.ipc"
        anvil = subprocess.Popen(["anvil", "--host", "127.0.0.1", "--port", "0", "--ipc", str(ipc),
                                  "--hardfork", "prague", "--chain-id", "31337", "--quiet"])
        try:
            for _ in range(200):
                if ipc.is_socket():
                    break
                if anvil.poll() is not None:
                    raise RuntimeError("Local Anvil exited before opening its socket")
                time.sleep(0.05)
            else:
                raise RuntimeError("Local Anvil socket did not become ready")

            def rpc(method, params):
                raw = subprocess.check_output(["cast", "rpc", "--rpc-url", str(ipc), "--raw", method],
                                              input=json.dumps(params), text=True)
                return json.loads(raw)

            runtime = generated["deployedBytecode"]["object"]
            rpc("anvil_setCode", [GENERATED_ADDRESS, runtime])
            init = adapter["bytecode"]["object"] + GENERATED_ADDRESS[2:].lower().rjust(64, "0")
            bound_runtime = rpc("eth_call", [{"data": init}, "latest"])
            if len(bound_runtime) != len(adapter["deployedBytecode"]["object"]):
                raise RuntimeError("Unexpected deployed adapter runtime length")
            return {
                "network": "Ephemeral Foundry integration test",
                "chainId": 31337,
                "module": {"address": MODULE_ADDRESS},
                "generatedVerifier": {"address": GENERATED_ADDRESS, "runtimeBytes": (len(runtime) - 2) // 2,
                                      "runtimeCodeKeccak256": rpc("web3_sha3", [runtime])},
                "adapter": {"address": ADAPTER_ADDRESS, "runtimeBytes": (len(bound_runtime) - 2) // 2,
                            "runtimeCodeKeccak256": rpc("web3_sha3", [bound_runtime])},
            }
        finally:
            anvil.terminate()
            anvil.wait()


def srs_and_key(acir, raw_vk, domain_size):
    # A portable proving key for this suite consists of the data consumed by bb prove.
    # Hash length-framed binary segments so independent clients can reproduce the ID.
    size = domain_size * 32
    crs = ROOT / ".tools/crs"
    with (crs / "bn254_g1_compressed.dat").open("rb") as source:
        g1 = source.read(size)
    g2 = (crs / "bn254_g2.dat").read_bytes()
    if len(g1) != size or hashlib.sha256(g1).hexdigest() != G1_SHA256 or hashlib.sha256(g2).hexdigest() != G2_SHA256:
        raise ValueError("SRS checksum mismatch. Run scripts/zk-tools.sh.")
    digest = hashlib.sha256()
    for part in (acir, raw_vk, g1, g2):
        digest.update(len(part).to_bytes(8, "big"))
        digest.update(part)
    return {
        "scheme": "Universal BN254 monomial KZG SRS from Aztec Ignition",
        "ceremony": "https://github.com/AztecProtocol/ignition-verification",
        "backendChunkTable": UPSTREAM + "/srs/factories/bn254_g1_chunk_hashes.hpp",
        "compressedG1": {"url": CRS_URL + "/g1_compressed.dat", "rangeStart": 0,
                         "rangeBytes": size, "points": domain_size, "sha256": hashlib.sha256(g1).hexdigest()},
        "g2": {"url": CRS_URL + "/g2.dat", "bytes": len(g2), "sha256": G2_SHA256},
    }, {
        "form": "Runtime-derived from ACIR, raw VK and universal SRS with bb 6.1.0 -t evm",
        "digestScope": "Portable proving material. bb has no serialized proving-key file for this target.",
        "encoding": "For each segment append its U64 big-endian byte length, then its bytes",
        "segments": ["base64-decoded bytecode from the ACIR artifact", "raw vk file",
                     "compressedG1 range", "g2 file"],
        "sha256": digest.hexdigest(),
    }


def build_manifest():
    generated, adapter = foundry_artifact("HonkVerifier"), foundry_artifact("SMRVerifier")
    source = GENERATED.read_text()

    def constant(name):
        match = re.search(r"uint256 constant " + name + r" = (0x[0-9a-fA-F]+|\d+);", source)
        if not match:
            raise ValueError("Missing generated Solidity constant " + name)
        return int(match.group(1), 0)

    log_n = constant("LOG_N")
    domain_size = constant("CIRCUIT_SIZE")
    if constant("REAL_NUMBER_PUBLIC_INPUTS") != 10 or domain_size != 1 << log_n:
        raise ValueError("Unexpected generated public input count or domain")
    acir = base64.b64decode(json.loads(ARTIFACT.read_bytes())["bytecode"], validate=True)
    srs, pk = srs_and_key(acir, VK.read_bytes(), domain_size)
    return {
        "relation": "Secret Multisig Account Recovery v1",
        "statement": "docs/eip/eip-secret-recovery.md#zero-knowledge-statement",
        "publicInputs": {"encoding": "Ten uint128 values, high limb before low, unsigned big-endian",
                         "order": ["scope", "C", "D", "S", "T"]},
        "suite": {"proofSystem": "UltraHonk", "flavor": "UltraKeccakZK", "curve": "BN254",
                  "polynomialCommitment": "KZG", "transcript": "Keccak-256", "verifierTarget": "evm",
                  "nargo": "1.0.0", "barretenberg": "6.1.0", "binaryPins": artifact_info(ROOT / "scripts/zk-tools.sh"),
                  "verifierGenerator": UPSTREAM + "/dsl/acir_proofs/honk_zk_optimized_contract.hpp",
                  "generatedSolidity": solidity_settings(generated), "adapterSolidity": solidity_settings(adapter)},
        "circuit": {"package": artifact_info(PROJECT / "Nargo.toml"),
                    "sources": [artifact_info(p) for p in sorted((PROJECT / "src").glob("*.nr"))],
                    "artifact": artifact_info(ARTIFACT),
                    "acirBytecodeSha256": hashlib.sha256(acir).hexdigest(), "evaluationDomain": domain_size,
                    "logN": log_n},
        "verificationKey": {**artifact_info(VK), "moduleKeyId": "0x" + hashlib.sha256(VK.read_bytes()).hexdigest(),
                            "bbTranscriptVkHash": "0x%064x" % constant("VK_HASH")},
        "provingKey": pk,
        "srs": srs,
        "proof": {"encoding": "bb binary proof, big-endian 32-byte words, external public inputs supplied separately",
                  "bytes": (82 + 12 * log_n) * 32, "wordOrder": [
                      "8 pairing-accumulator limbs", "Gemini masking commitment",
                      "W_L, W_R, W_O, lookup read counts, lookup read tags, W_4, lookup inverses, Z_PERM",
                      "Libra concatenation commitment and sum", "sumcheck univariates (9 Fr per round)",
                      "42 entity evaluations", "Libra evaluation", "Libra grand product and quotient commitments",
                      "Gemini fold commitments", "Gemini A evaluations", "4 Libra evaluations",
                      "Shplonk Q and KZG quotient commitments"],
                  "scalars": "Canonical Fr, 0 <= value < 21888242871839275222246405745257275088548364400416034343698204186575808495617",
                  "g1": "Affine (x,y), both < 21888242871839275222246405745257275088696311157297823662689037894645226208583. EIP-196/197 enforce curve membership. (0,0) encodes the identity.",
                  "pairingAccumulator": "Two affine points, each coordinate split into low 136 and high 120 bits. Reconstructed coordinates must be canonical Fq. All-zero limbs select the default accumulator. Otherwise both points must be nonidentity."},
        "generatedSource": artifact_info(GENERATED),
        "deployment": local_deployment(generated, adapter),
    }


def check_prover():
    manifest_bytes = (PROJECT / "manifest.json").read_bytes()
    expected = os.environ.get("SMR_MANIFEST_SHA256")
    if expected is None:
        sidecar = (PROJECT / "manifest.sha256").read_text().split()
        if len(sidecar) != 2 or sidecar[1] != "manifest.json":
            raise SystemExit("Invalid manifest.sha256")
        expected = sidecar[0]
    if expected.startswith("0x"):
        expected = expected[2:]
    if not re.fullmatch("[0-9a-fA-F]{64}", expected) or hashlib.sha256(manifest_bytes).hexdigest() != expected.lower():
        raise SystemExit("Recovery manifest does not match the trusted SHA-256 digest")
    manifest = json.loads(manifest_bytes)
    # Only open these known paths. A manifest cannot redirect the prover's reads.
    for path, record in ((ROOT / "scripts/zk-tools.sh", manifest["suite"]["binaryPins"]),
                         (ARTIFACT, manifest["circuit"]["artifact"]), (VK, manifest["verificationKey"])):
        if any(record.get(k) != value for k, value in artifact_info(path).items()):
            raise SystemExit("Recovery artifact does not match the manifest: " + path.relative_to(ROOT).as_posix())
    print("Verified recovery prover artifacts against manifest " + expected.lower())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--check", action="store_true", help="rebuild and compare manifest and content address")
    action.add_argument("--check-prover", action="store_true",
                        help="authenticate the checked-in proving artifacts without starting a node")
    args = parser.parse_args()
    if args.check_prover:
        check_prover()
        return
    payload = (json.dumps(build_manifest(), indent=2) + "\n").encode()
    addr = hashlib.sha256(payload).hexdigest()
    for name, data in (("manifest.json", payload), ("manifest.sha256", (addr + "  manifest.json\n").encode())):
        path = PROJECT / name
        if args.check:
            if path.read_bytes() != data:
                raise SystemExit("Mismatch in " + str(path.relative_to(ROOT)))
        else:
            path.write_bytes(data)
    print("Manifest SHA-256 " + addr)


if __name__ == "__main__":
    main()
