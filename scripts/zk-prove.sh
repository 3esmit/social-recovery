#!/usr/bin/env bash
# Solve a private JSON witness locally; publish only the proof and ten public words.
set -euo pipefail
if (( $# != 2 )); then
    echo 'Usage: scripts/zk-prove.sh WITNESS.json NEW_OUTPUT_DIRECTORY' >&2
    exit 2
fi
umask 077
root=$(cd -- "$(dirname -- "$0")/.." && pwd)
"$root/scripts/zk-manifest.py" --check-prover
witness=$(realpath -e -- "$1")
output=$(realpath -m -- "$2")
if [[ -e "$output" ]]; then
    echo 'Choose a new output directory for this proof.' >&2
    exit 2
fi
mkdir -p -- "$(dirname -- "$output")"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
publish=$(mktemp -d -- "$(dirname -- "$output")/.smr-proof.XXXXXXXX")
trap 'rm -rf -- "$work" "$publish"' EXIT
bin=$root/.tools/bin
artifacts=$root/circuits/recovery/artifacts

"$root/scripts/zk-tools.sh"
(cd "$artifacts" && sha256sum --check vk.sha256)
"$bin/noir-execute" --artifact-path "$artifacts/recovery.json" --prover-file "$witness" \
    --output-dir "$work" --witness-name recovery

"$bin/bb" prove -t evm -b "$artifacts/recovery.json" -k "$artifacts/vk" \
    -w "$work/recovery.gz" --verify -o "$publish"
test "$(wc -c < "$publish/public_inputs")" -eq 320
mv -T -- "$publish" "$output"
