#!/usr/bin/env bash
# Install the Linux x86-64 recovery proof toolchain without changing the system.
set -euo pipefail

if [[ $(uname -sm) != 'Linux x86_64' ]]; then
    echo 'The pinned release binaries require Linux x86-64.' >&2
    exit 1
fi
root=$(cd -- "$(dirname -- "$0")/.." && pwd)
tools="$root/.tools"
bin="$tools/bin"
cache="$tools/downloads"
crs="$tools/crs"
mkdir -p "$bin" "$cache" "$crs" "$tools/nargo-home/nargo"
exec 9>"$tools/install.lock"
flock 9
scratch=$(mktemp -d "$tools/install.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT

matches() {
    [[ -f $1 ]] && printf '%s  %s\n' "$2" "$1" | sha256sum --check --status
}

# Validate existing files too. Publish only complete, hash-checked downloads.
fetch() {
    local url=$1 path=$2 digest=$3
    shift 3
    if matches "$path" "$digest"; then return; fi
    curl --fail --silent --show-error --location --retry 3 --proto '=https' \
        "$@" --output "$scratch/download" "$url"
    if ! matches "$scratch/download" "$digest"; then
        echo "SHA-256 mismatch for $url" >&2
        exit 1
    fi
    mv -f -- "$scratch/download" "$path"
}

extract_tool() {
    local archive=$1 member=$2 name=$3 digest=$4
    if matches "$bin/$name" "$digest"; then return; fi
    tar -xOzf "$archive" "$member" > "$scratch/binary"
    matches "$scratch/binary" "$digest"
    chmod 755 "$scratch/binary"
    mv -f -- "$scratch/binary" "$bin/$name"
}

noir=noir-x86_64-unknown-linux-gnu.tar.gz
bb=barretenberg-amd64-linux.tar.gz
fetch "https://github.com/noir-lang/noir/releases/download/v1.0.0/$noir" "$cache/$noir" \
    a62f5b44a6db8ca8f0c20f841aa788ea56776e5aaf2ebd672c02dcf397901264
fetch "https://github.com/AztecProtocol/aztec-packages/releases/download/v6.1.0/$bb" "$cache/$bb" \
    6146d8a9fbe15f6b200397bddd29dde4dc154ae9736be7a4040fb0783ada5ceb
extract_tool "$cache/$noir" ./nargo nargo.real 30707a7f7b372413a07c54a6376ac408418b4453901b3c479d3590eb1ec47842
extract_tool "$cache/$noir" ./noir-execute noir-execute ca905ab613cbcf71f8ef9dd6aa82806da762cde5e12e342abf851f0a870d5c64
extract_tool "$cache/$bb" bb bb.real 8126db555c9989aae4374f9a661284894dc044fe6f37058b02922c7fcd1d1a74

fetch 'https://binaries.soliditylang.org/linux-amd64/solc-linux-amd64-v0.8.30+commit.73712a01' "$bin/solc-0.8.30" \
    f3e987dc6ecebd4bd350c48edcbc320b46cf9e3109bd3fc3d88f1acaf4c428f7
chmod 755 "$bin/solc-0.8.30"

# Eight complete 4 MiB chunks from the Ignition SRS (2^20 compressed points).
# Their individual SHA-256 anchors are embedded in the pinned bb release.
fetch 'https://crs.aztec-cdn.foundation/g1_compressed.dat' "$crs/bn254_g1_compressed.dat" \
    f767d001dd244d42bb3863f0edc7644356ba33c662fe4fe6fb98793f8b918bd4 --range 0-33554431
fetch 'https://crs.aztec-cdn.foundation/g2.dat' "$crs/bn254_g2.dat" \
    01797bfc4de5a96f0e516a9ea4537d18786dc30cb991aca4274c95822b69c32f

# Nargo 1.0 uses dirs::home_dir()/nargo for its dependency lock even if the
# circuit has no dependencies. Limit the override to the Nargo child process.
cat > "$scratch/nargo" <<'WRAPPER'
#!/usr/bin/env bash
set -euo pipefail
tools=$(cd -- "$(dirname -- "$0")/.." && pwd)
exec env HOME="$tools/nargo-home" "$tools/bin/nargo.real" "$@"
WRAPPER

# The dynamic bb binary requires glibc 2.34. Ubuntu 20.04 ships 2.31.
# On older hosts, dpkg-deb extracts Bookworm's signed-index, hash-pinned
# libc package locally. Only bb uses its loader and library search path.
glibc=$(getconf GNU_LIBC_VERSION)
if ! printf '2.34\n%s\n' "${glibc#glibc }" | sort -VC; then
    libc="$cache/libc6_2.36-9+deb12u14_amd64.deb"
    fetch 'https://snapshot.debian.org/file/c534c6c7f912b61ca26b7cf4082235a0343b8751' "$libc" \
        ba4f88f73dbc3ae9055f3c20f4523bfdbaf1ad13ff95e258924f77d20b4fbedf
    dpkg-deb -x "$libc" "$scratch/libc"
    mkdir -p "$tools/bb-libc"
    mv -f -- "$scratch/libc/lib/x86_64-linux-gnu/"{ld-linux-x86-64.so.2,libc.so.6} "$tools/bb-libc/"
    bb_exec='exec "$tools/bb-libc/ld-linux-x86-64.so.2" --library-path "$tools/bb-libc" "$tools/bin/bb.real" "$@"'
else
    bb_exec='exec "$tools/bin/bb.real" "$@"'
fi
cat > "$scratch/bb" <<'WRAPPER'
#!/usr/bin/env bash
set -euo pipefail
tools=$(cd -- "$(dirname -- "$0")/.." && pwd)
export BB_VERIFY_CRS=1
export CRS_PATH="$tools/crs"
WRAPPER
printf '%s\n' "$bb_exec" >> "$scratch/bb"
chmod 755 "$scratch"/{nargo,bb}
mv -f -- "$scratch"/{nargo,bb} "$bin/"
"$bin/nargo" --version
"$bin/bb" --version
"$bin/solc-0.8.30" --version
