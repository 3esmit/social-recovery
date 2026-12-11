# Recovery proof

This Noir circuit proves knowledge of the active policy key and membership of a weighted quorum in a private 64-slot guardian tree. Its only public inputs are ten unsigned 128-bit limbs, the high and low halves of `scope`, `C`, `D`, `S` and `T`, in that order. The module verifies the consent signatures before calling the verifier. [Canonical statement](../../docs/eip/eip-secret-recovery.md#zero-knowledge-statement)

## Build and test

Run these commands at the repository root on Linux x86-64. Use Foundry with Solidity 0.9.0, Python 3 and the command-line tools used by the bootstrap script, including Bash, curl, tar, gzip, sha256sum and flock. The fixture generator also uses the Python reference dependencies, libargon2 and pycryptodomex.

```sh
./scripts/zk-tools.sh
(cd circuits/recovery && ../../.tools/bin/nargo test)
./scripts/zk-build.sh
./scripts/zk-manifest.py --check
(cd circuits/recovery && sha256sum --check manifest.sha256)
forge test --match-path test/smr/RealProof.t.sol -vv
```

The bootstrap verifies the pinned downloads in `.tools/`. Its Nargo wrapper sets a process-local home for the package lock. Barretenberg's Linux release needs glibc 2.34 or newer. On older systems, including Ubuntu 20.04, the bootstrap extracts a checksum-pinned Debian libc under `.tools/` and starts bb with its private loader. The system loader and libraries keep their original configuration.

The build compiles the circuit, derives its verification key and generates the optimized Keccak-ZK UltraHonk Solidity verifier. Foundry compiles the generated source with solc 0.8.30 and the adapter with solc 0.9.0. Both target Prague with 200 optimizer runs. The build records hashes for the portable ACIR, raw key, generated source and deployed verifier bytecode. [Manifest](manifest.json)

## Prove locally

The desktop benchmarks include native and Chromium witness times, proving times, memory use and onchain verification costs at one and sixteen signers. [Measurements and reproduction commands](benchmarks.md)

A witness JSON object contains `limbs`, `key`, `root`, `threshold`, `count` and exactly 16 `rows`. Use decimal strings for the ten 128-bit limbs so JSON number handling never rounds them. Keys, digests, blinds, addresses and path siblings are arrays of bytes. Each active row supplies an ascending signer address, kind, weight, blind, slot and six siblings from the leaf upward. Every field of an unused row is zero. Salt enters through the public policy scope, which the module recomputes. The encrypted kit and the owner password stay outside this witness interface.

For a public test witness, run the commands below. The generator also accepts `--count 1` through `--count 16` with `--witness-only`. The proving script runs locally and writes the raw `proof` and the 320-byte `public_inputs` file to the output directory. Fresh proofs may differ because the prover uses randomness.

```sh
work=$(mktemp -d)
python3 -B scripts/regenerate-smr-proof-fixture.py --witness-only "$work/witness.json"
./scripts/zk-prove.sh "$work/witness.json" "$work/output"
```

Use `./scripts/zk-build.sh --fixture` to rebuild the suite and regenerate its proof in one command. Set `PYTHON` to the Python interpreter with the reference dependencies if needed. After a build, run `python3 -B scripts/regenerate-smr-proof-fixture.py` to replace the public Foundry fixture with a newly verified proof. Its module and account addresses, signers and policy data are deterministic. Actual recovery witnesses disclose the policy key and guardian openings to anyone who can read them.

## Artifact identity

`manifest.sha256` identifies the exact bytes of `manifest.json` by SHA-256. The checked-in deployment entry describes the 31337 Foundry fixture. For another deployment, publish an address-bound manifest, record the actual runtime hashes and back up the authenticated manifest digest at enrollment. A client compares that digest, the installed verifier address, both runtime hashes and the artifact hashes before proving. [Deployment requirements](../../docs/eip/eip-secret-recovery.md#zero-knowledge-statement)

`zk-prove.sh` checks the manifest, ACIR, raw VK and tool installer before reading any private inputs. Supply the trusted enrollment digest with `SMR_MANIFEST_SHA256=<hex-digest>`. The default uses the repository's `manifest.sha256` for local tests. Run `./scripts/zk-manifest.py --check-prover` to perform just these checks offline.

The verification-key ID is SHA-256 of the raw `artifacts/vk` bytes. The manifest records bb's transcript VK hash separately. bb constructs its internal proving key in memory. The portable proving-material digest covers four ordered segments. Prefix each segment with its eight-byte big-endian length, then append its bytes. The segments are the base64-decoded ACIR bytecode, raw VK, listed compressed G1 prefix and G2 file. The universal BN254 KZG setup comes from Aztec Ignition. [Ceremony verification](https://github.com/AztecProtocol/ignition-verification) · [bb 6.1.0 SRS loader](https://github.com/AztecProtocol/aztec-packages/blob/v6.1.0/barretenberg/cpp/src/barretenberg/srs/factories/get_bn254_crs.cpp)

The portable Noir artifact includes standard-library sources under MIT. The generated verifier retains its upstream Apache-2.0 notices and distribution license. [Noir license](artifacts/LICENSE-Noir-MIT) · [Generated verifier license](../../src/verifiers/generated/LICENSE-APACHE)
