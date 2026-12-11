# Recovery circuit measurements

Measured on 2026-12-11 with the released circuit and verification key, a Ryzen 9 9950X with 24 logical CPUs available, Noir 1.0.0 and bb 6.1.0. The fixed circuit uses **45,600 ACIR opcodes, 1,025,936 Barretenberg rows and a 2²⁰ proving domain** for either quorum size. Each verified proof was **10,304 bytes**, with ten public limbs encoded separately in 320 bytes. [Manifest](manifest.json)

| Measured operation | 1 approval | 16 approvals |
| --- | ---: | ---: |
| Native witness generation | 0.07 s | 0.08 s |
| Native proof generation and verification | 4.03 s | 4.03 s |
| Peak native prover RSS | 1,485 MiB | 1,485 MiB |
| Browser witness generation | 0.325 s | 0.301 s |
| Browser prover initialization including SRS | 2.70 s | 2.91 s |
| Browser proof generation | 8.74 s | 7.94 s |
| Separate browser verification call | 0.089 s | 0.073 s |
| Peak Chromium renderer RSS | 2,057 MiB | 1,973 MiB |

Native times are medians of three alternating runs with the pinned key, cached SRS, 24 threads and SRS integrity checks enabled. Peak RSS is the maximum across those runs, measured with GNU time. Browser measurements used headless desktop Chromium 160.0.8195.19, eight WASM threads and a fresh browser process for each quorum. Each run verified the proof and compared the public inputs with the independently generated fixture. Renderer RSS uses the Linux process high-water mark. These measurements cover this desktop only.

**Cold inputs.** The ACIR/ABI artifact is 892,807 bytes, the verification key 1,888 bytes, the compressed G1 SRS 33,554,432 bytes and G2 128 bytes. An uncached HTTPS range request for the G1 prefix took 0.68 s on this connection. The browser loads the prover and witness runtimes in addition to those inputs. The two Noir WASM modules total 3,839,859 uncompressed bytes. The bundled threaded bb module used approximately 4.04 MB over compressed HTTP. The timing rows begin after loading the circuit, public test input, verification key, SRS files and Noir runtime. Account enrollment, signature collection and Argon2id run outside the circuit.

## EVM costs

The real proof scheduled and finalized on the demo host at each quorum size. Call-frame gas below comes from a Prague Foundry trace of `schedule`. Transaction gas comes from `forge test --isolate --gas-report` and includes calldata. Each batch included one ERC-1271 signer where the count was at least two. The generated verifier deployed to 17,574 bytes, the adapter to 978 bytes.

| Gas | 1 approval | 2 approvals | 16 approvals |
| --- | ---: | ---: | ---: |
| Generated verifier | 773,293 | 773,293 | 773,293 |
| Adapter including generated verifier | 782,599 | 782,599 | 782,599 |
| Schedule call | 870,688 | 885,669 | 966,918 |
| Schedule transaction | 1,056,548 | 1,073,549 | 1,184,026 |

The two-approval result uses the repository's public integration fixture. The endpoint measurements use the same Foundry test with a matching policy, genuine proof and signatures for each count. Fresh proofs use randomness, so transaction calldata gas can vary between runs. [Integration test](../../test/smr/RealProof.t.sol)

## Reproduction

From the repository root, run `./scripts/zk-build.sh`. Use Python with the [reference dependencies](README.md#build-and-test). The following commands generate public test inputs and time the two native operations separately.

```sh
work=$(mktemp -d)
art=circuits/recovery/artifacts
.tools/bin/bb gates -t evm -b "$art/recovery.json"
for n in 1 16; do
  python3 -B scripts/regenerate-smr-proof-fixture.py --count "$n" --witness-only "$work/n$n.json"
  /usr/bin/time -f '%e s, %M KiB RSS' .tools/bin/noir-execute \
    -a "$art/recovery.json" -p "$work/n$n.json" -o "$work" -w "witness$n"
  mkdir "$work/out$n"
  /usr/bin/time -f '%e s, %M KiB RSS' .tools/bin/bb prove -t evm \
    -b "$art/recovery.json" -w "$work/witness$n.gz" -k "$art/vk" --verify -o "$work/out$n"
done

forge test --match-test testScheduleAndFinalizeWithGenuineProof -vvvv
forge test --match-test testScheduleAndFinalizeWithGenuineProof --isolate --gas-report
```

To reproduce the one- and sixteen-guardian EVM measurements, use the proof outputs above in a temporary copy of the same Foundry harness. This keeps the checked-in two-guardian fixture intact.

```sh
bench="$work/forge"
mkdir -p "$bench"/{test/{smr,fixtures},circuits/recovery/artifacts}
cp -R src lib foundry.toml "$bench/"
cp test/smr/RealProof{Fixture.sol,.t.sol} "$bench/test/smr/"
cp "$art/vk" "$bench/circuits/recovery/artifacts/"
for n in 1 16; do
  python3 -B - "$n" "$work" <<'PYBENCH'
import json, runpy, sys
from pathlib import Path
n, work = int(sys.argv[1]), Path(sys.argv[2])
generate = runpy.run_path("scripts/regenerate-smr-proof-fixture.py")["witness_and_request"]
_, fixture = generate(n)
fixture["proof"] = "0x" + (work / f"out{n}" / "proof").read_bytes().hex()
(work / "forge/test/fixtures/smr-recovery.json").write_text(json.dumps(fixture))
PYBENCH
  (cd "$bench" && forge test --match-test testScheduleAndFinalizeWithGenuineProof -vvvv)
  (cd "$bench" && forge test --match-test testScheduleAndFinalizeWithGenuineProof --isolate --gas-report)
done
```

For a browser run, use the same temporary directory with its two public test inputs. The page uses the official Noir and Barretenberg WASM packages. The local preview serves its files with cross-origin isolation for shared memory. Open `http://127.0.0.1:5178/?count=1` and `http://127.0.0.1:5178/?count=16` in fresh Chromium sessions.

```sh
npm_config_cache=/tmp/npm-cache npm install --prefix "$work" --no-audit --no-fund --ignore-scripts \
  vite@8.4.2 pako@2.2.0 @noir-lang/noir_js@1.0.0 @aztec-foundation/bb.js@6.1.0
cp circuits/recovery/benchmarks/browser.html "$work/index.html"
cat > "$work/vite.config.mjs" <<'JS'
export default {
  build: { target: 'esnext', minify: false },
  worker: { format: 'es' },
  preview: { headers: {
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp'
  } }
};
JS
(cd "$work" && ./node_modules/.bin/vite build)
mkdir "$work/dist/data"
cp "$art/recovery.json" "$art/vk" "$work/n1.json" "$work/n16.json" "$work/dist/data/"
cp .tools/crs/bn254_g1_compressed.dat "$work/dist/data/g1.dat"
cp .tools/crs/bn254_g2.dat "$work/dist/data/g2.dat"
(cd "$work" && ./node_modules/.bin/vite preview --host 127.0.0.1 --port 5178 --strictPort)
```
