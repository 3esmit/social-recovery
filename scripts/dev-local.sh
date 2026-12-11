#!/usr/bin/env bash
set -euo pipefail
# Each background job gets its own process group, including npm and its Vite child.
set -m

cd "$(dirname -- "${BASH_SOURCE[0]}")/.."
export npm_config_cache="${npm_config_cache:-/tmp/npm-cache}"
rpc_url=http://127.0.0.1:8545
# Public Anvil test credentials. Only use on this disposable loopback chain.
mnemonic='test test test test test test test test test test test junk'
anvil_key_0=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80

anvil_pid=
vite_pid=
cleanup() {
    trap - EXIT
    for pid in "$vite_pid" "$anvil_pid"; do
        if [[ -n "$pid" ]]; then
            kill -TERM -- "-$pid" 2>/dev/null || true
            wait "$pid" 2>/dev/null || true
        fi
    done
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

if cast chain-id --rpc-timeout 1 --rpc-url "$rpc_url" >/dev/null 2>&1; then
    echo "Port 8545 already serves an RPC. Stop it before launching the demo." >&2
    exit 1
fi
anvil --host 127.0.0.1 --port 8545 --chain-id 31337 --hardfork prague --mnemonic "$mnemonic" --quiet &
anvil_pid=$!

chain_id=
for ((attempt = 0; attempt < 50; attempt++)); do
    if ! kill -0 "$anvil_pid" 2>/dev/null; then
        echo "Anvil exited before it was ready." >&2
        exit 1
    fi
    if chain_id=$(cast chain-id --rpc-timeout 1 --rpc-url "$rpc_url" 2>/dev/null); then
        break
    fi
    sleep 0.1
done
if [[ "$chain_id" != 31337 ]]; then
    echo "Expected local Anvil chain 31337 at $rpc_url." >&2
    exit 1
fi

mkdir -p app/public/deployments
# The generated verifier has its own compiler and is loaded from its artifact by the script.
forge build
forge script script/DeploySMR.s.sol:DeploySMR --rpc-url "$rpc_url" --broadcast --private-key "$anvil_key_0"
npm --prefix app run dev -- --port 5173 --strictPort &
vite_pid=$!
wait "$vite_pid"
