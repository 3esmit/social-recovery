#!/usr/bin/env bash
# Rebuild the released circuit, verification key and Solidity verifier from source.
set -euo pipefail
root=$(cd -- "$(dirname -- "$0")/.." && pwd)
cd "$root"

if (( $# > 1 )) || [[ $# == 1 && $1 != --fixture ]]; then
    echo 'Usage: scripts/zk-build.sh [--fixture]' >&2
    exit 2
fi

scripts/zk-tools.sh
circuit=$root/circuits/recovery
artifacts=$circuit/artifacts
bin=$root/.tools/bin
generated=$root/src/verifiers/generated
mkdir -p "$artifacts" "$generated"
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT

(cd "$circuit" && "$bin/nargo" compile --force --deny-warnings)
# Nargo embeds absolute paths in its source map. Retain the executable bytecode,
# ABI and diagnostics verbatim apart from making local source filenames portable.
python3 - "$circuit" "$scratch/recovery.json" <<'PY'
import json
from pathlib import Path
import sys

project, output = map(Path, sys.argv[1:])
artifact = json.loads((project / "target/recovery.json").read_text())
for source in artifact["file_map"].values():
    path = Path(source["path"])
    if path.is_absolute():
        source["path"] = path.relative_to(project).as_posix()
output.write_text(json.dumps(artifact, separators=(",", ":"), sort_keys=True) + "\n")
PY

"$bin/bb" gates -t evm -b "$scratch/recovery.json" > "$circuit/target/gates.json"
"$bin/bb" write_vk -t evm -b "$scratch/recovery.json" -o "$scratch"
"$bin/bb" write_solidity_verifier -t evm --optimized -k "$scratch/vk" -o "$scratch/HonkVerifier.sol"
(cd "$scratch" && sha256sum vk > vk.sha256)
install -m 644 "$scratch"/{recovery.json,vk,vk.sha256} "$artifacts/"
install -m 644 "$scratch/HonkVerifier.sol" "$generated/HonkVerifier.sol"

forge build src/verifiers/generated/HonkVerifier.sol src/verifiers/SMRVerifier.sol
scripts/zk-manifest.py
python3 -m json.tool "$circuit/target/gates.json"
cat "$artifacts/vk.sha256"

if [[ ${1:-} == --fixture ]]; then
    "${PYTHON:-python3}" -B scripts/regenerate-smr-proof-fixture.py
fi
