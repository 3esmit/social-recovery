# Password-gated social recovery for smart accounts

If you lose the wallet key that controls your smart account, you can recover it with your password, an encrypted recovery kit and help from friends you chose in advance. Each friend uses their own wallet to approve the same new owner. A proof shows that the friends who signed have enough voting weight. Their invitations contain only their own details, and friends can help without paying gas. [Secret Multisig Account Recovery specification](docs/eip/eip-secret-recovery.md)

**Unaudited prototype. Do not use with real funds.**

## How recovery works

| Step | What happens |
| --- | --- |
| Protect | The owner assigns weights to 1–64 friends and chooses a threshold reachable by at most 16 of them. An ENS name is resolved once and the owner confirms the address and wallet type. The app places the guardians in a private 64-slot SHA-256 Merkle tree. The ERC-7579 module records a proposed commitment and salt. Anyone can activate it after the deployment’s delay. |
| Prepare | On a replacement device, the requester unlocks the kit and checks it against the account’s active policy. They prove control of the proposed new wallet, then save a tested **successor kit and separate receipt** before inviting friends. |
| Approve | Each friend checks the account, network, new owner and deadline and signs an EIP-712 request that also names the next policy. The module accepts Ethereum signing keys and ERC-1271 contract wallets. The requester collects replies privately. |
| Schedule | A local Noir prover shows knowledge of the password-derived key and a sufficiently weighted quorum. A relayer submits the signatures and proof together. The immutable module checks them, consumes the request nonce and starts the waiting period. |
| Finalize | The current owner can veto a queued recovery. Once the delay passes, anyone can finalize during a seven-day window. The account rotates its owner and activates the signed successor policy in one transaction. If the account hook fails, the request stays queued for retry. Anyone can clear an expired request. |

An enrollment or policy replacement has its own waiting period. During replacement the active policy still works. The current owner can invalidate outstanding signatures before scheduling. [Executor module](src/SecretMultisigRecovery.sol) · [Demo account and owner hook](src/demo/SMRDemoAccount.sol) · [Lifecycle tests](docs/eip/conformance.md)

## Run the local demo

Install Foundry with `foundryup` and use npm with Node.js 22.22.2+ on the 22.x line, 24.15.0+ on the 24.x line, or 26+. Clone recursively for forge-std, pinned at `0f3a88a`. In an existing checkout run `git submodule update --init`. [Foundry installation](https://www.getfoundry.sh/introduction/installation/)

```sh
git clone --recursive https://github.com/3esmit/social-recovery.git
cd social-recovery
npm --prefix app ci
./scripts/dev-local.sh
```

Open the app at [localhost:5173](http://localhost:5173). The launcher starts a fresh Anvil chain at `127.0.0.1:8545` (chain ID 31337), deploys the generated verifier, adapter, module, demo account and local ENS, then starts Vite. Ctrl-C stops the services. Restarting the launcher resets the chain. Use the **Demo wallet (local test chain only)** selector to switch between the public Anvil identities. [Deployment script](script/DeploySMR.s.sol)

| Demo wallet | Role | Enter when choosing friends |
| --- | --- | --- |
| Anvil #0 | Original account owner | |
| Anvil #1 | Alice | `0x70997970C51812dc3A010C7d01b50e0d17dc79C8` |
| Anvil #2 | Bob | `0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC` |
| Anvil #3 | Carol | `carol.eth` |
| Anvil #4 | New owner | |

1. As #0, open **Protect my account**. Give Alice, Bob and Carol 50 points each and require 100. Download the encrypted kit and its receipt, confirm you saved both, and install protection. In **Check protection**, advance the local clock by the one-day delay and activate the policy.
2. Switch to #4 and open **Recover my account**. Import both files and enter the password. Confirm the new wallet, then save the next kit and its receipt. Keep the requester tab open while collecting replies.
3. Send one invitation to Alice and another to Carol. Open each in its own browser session, select the invited wallet, check the requested destination with the requester and sign. Return both response links to the requester.
4. With 100 points, prepare the proof and schedule. Advance the local clock again and finalize. The status page now shows #4 as owner at epoch 2. Open the successor kit in a fresh session to verify the new backup.

### Screenshots

The browser scenario captures every UI kit flow at 1280×900 and key mobile screens at 375×812. See the component mapping and capture inventory in [docs/uikit.md](docs/uikit.md). The gallery below uses the eight original screenshot paths.

![The owner checks three friends and their weights before saving the recovery kit.](app/e2e/screenshots/protect-review.png)

![A guardian reviews the proposed owner, network and deadline before signing.](app/e2e/screenshots/guardian-approve.png)

![The requester collects replies from the selected friends before scheduling.](app/e2e/screenshots/recover-progress.png)

Other screens show the [landing page](app/e2e/screenshots/landing.png), [protection status](app/e2e/screenshots/status.png), [local proof generation](app/e2e/screenshots/proving.png), [queued recovery](app/e2e/screenshots/queued.png) and [completed recovery](app/e2e/screenshots/recovery-success.png).

The app bundles Inter (400/600/700), Playfair Display (400/700) and Cascadia Mono (400/600/700) with Vite. All three use the SIL Open Font License 1.1 (OFL-1.1). The license notices ship with the build. [Inter](app/public/fonts/licenses/inter.txt) · [Playfair Display](app/public/fonts/licenses/playfair-display.txt) · [Cascadia Mono](app/public/fonts/licenses/cascadia-mono.txt)

## Build and test

Foundry targets Prague. The module, host and adapter use Solidity 0.9.0 (`e1c1dafd`, released 2026-12-08). The generated verifier uses Solidity 0.8.30. The native proof bootstrap supports Linux x86-64 and installs pinned Noir 1.0.0 and Barretenberg 6.1.0 into the ignored `.tools/` directory. The demo uses the checked-in circuit and verifier. [Foundry configuration](foundry.toml) · [Proof build requirements](circuits/recovery/README.md#build-and-test)

Run these commands from the repository root after `npm --prefix app ci`. The rebuild regenerates the verifier and key from the circuit source. The two vector comparisons check the EIP example and the shared Python/Solidity/TypeScript fixture. Both require Python 3, the system libargon2 runtime and the `pycryptodomex` package. On Debian/Ubuntu the system packages are `libargon2-1` and `python3-venv`.

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install pycryptodomex
./scripts/zk-tools.sh
./scripts/zk-build.sh
./scripts/zk-manifest.py --check
.tools/bin/nargo --program-dir circuits/recovery test --deny-warnings
forge build
forge test -vv
forge fmt --check
forge snapshot --check
python -B docs/reference/vectors.py | diff -u docs/reference/vectors.json -
python -B docs/reference/smr_ui_vectors.py | diff -u test/vectors/smr-ui.json -
npm --prefix app run typecheck
npm --prefix app run lint
npm --prefix app test
npm --prefix app run build
```

**Browser end to end.** Stop any running demo so ports 5173 and 8545 are free. Playwright starts its own fresh deployment, runs the real Web Worker prover, checks the owner and epoch onchain and reopens the successor kit in a fresh context. Set `SMR_UPDATE_SCREENSHOTS=1` on the test command to refresh the eight original PNGs in `app/e2e/screenshots/` and the UI kit captures in `app/e2e/screenshots/uikit/`. [Browser scenario](app/e2e/recover.spec.ts)

```sh
export PLAYWRIGHT_BROWSERS_PATH=/tmp/pw-browsers
(cd app && npx playwright install chromium --with-deps)
npm --prefix app run e2e
```

**Viem and Node end to end.** Start `./scripts/dev-local.sh` again and leave the freshly deployed account untouched. In a second terminal at the repository root, run the following command. It exercises the app backend, two typed signatures, local WASM proving, both delays, owner readback and successor restoration. Restart the demo before repeating. [Node scenario](app/scripts/e2e-recover.ts)

```sh
node scripts/e2e-recover.mjs
```

## Proof cost and deployment

The fixed circuit uses 1,025,936 Barretenberg rows and produces a 10,304-byte UltraHonk proof on BN254. The module supplies ten public 128-bit limbs. On a Ryzen 9 9950X with 24 logical CPUs available, native proving **and verification** took 4.03 s for both one and sixteen approvals. Desktop Chromium with eight WASM threads spent **7.94–8.74 s proving** after initialization. Peak renderer memory was **1,973–2,057 MiB**. Allow several GiB of free memory. First use also downloads the 32 MiB public SRS prefix and the local proving software. [Benchmark methodology and reproduction](circuits/recovery/benchmarks.md)

With two approvals (one ERC-1271), the measured generated verifier used **773,293 gas** and the complete scheduling transaction used **1,073,549 gas** including calldata. The deployed verifier embeds the key. Before proving, the app checks the deployment manifest against the enrollment receipt and authenticates the onchain code and public proving assets. [Verifier manifest](circuits/recovery/manifest.json) · [Gas measurements](circuits/recovery/benchmarks.md#evm-costs)

Vite sets `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` for development and preview. A static deployment needs HTTPS, both headers, same-origin proof assets, its deployment metadata and an `index.html` fallback for app routes. For a remote RPC, configure `VITE_RECOVERY_CHAIN_ID`, `VITE_RECOVERY_RPC_URL` and the independently trusted `VITE_SMR_MANIFEST_SHA256` at build time. The supplied host integration targets the demo account. [Deployment loader](app/src/local-deployment.ts)

## Security and privacy

- **Keep the kit and receipt accessible after device loss.** The client uses NFC-normalized input and Argon2id with 64 MiB, three iterations and four lanes. Domain-separated keys protect the SMR1 backup with ChaCha20-Poly1305 and open the policy commitment. A copied encrypted kit permits offline password guesses. Losing the password, kit or a sufficient quorum can prevent recovery.
- **Check the request with your friend.** Confirm the account, network and new owner through a channel you already trust. Invitations and replies travel in URL fragments. Anyone who has a link can read it. The submitted batch publicly identifies every participating wallet and its signature. Individual weights, threshold and Merkle paths stay private. Repeated recoveries can reveal more of the roster.
- **Key theft remains dangerous.** A holder of the current owner key can move funds, veto a request or uninstall the module. The integration rotates the authority managed by the host. Other validators, allowances or an EIP-7702 account’s original key can retain authority. The proof witness and password stay on the requester’s device. [Security considerations](docs/eip/eip-secret-recovery.md#security-considerations)

## Project status

| Stage | Status | Delivered |
| --- | --- | --- |
| 0 | Done | Repository, research and reference collection |
| 1 | Done | ERC-2429 contracts and Foundry tests |
| 2 | Done | Successor specification, implementation review and reference encodings |
| 3 | Done | Owner and guardian screens for ERC-2429 |
| 4 | Done | SMR executor, Noir circuit, generated verifier, conformance tests, browser app and end-to-end demo |

The last ERC-2429 demo is available at `de560df`. Its kits and signatures use an incompatible protocol. The current owner must enroll a fresh policy to use SMR. [Historical checkout](https://github.com/3esmit/social-recovery/tree/de560df03b7b5ebd759834aa613fa8a18103d317) · [ERC-2429 implementation notes](docs/erc2429-implementation.md) · [Migration record](docs/stage4-plan.md#status)

## Repository guide

| Directory | Contents |
| --- | --- |
| [docs/eip](docs/eip/) | Canonical draft, review, changelog and conformance matrix |
| [src](src/) | Executor module, account interfaces, demo host and verifier |
| [circuits/recovery](circuits/recovery/) | Noir statement, compiled artifact, verification key, manifest and benchmarks |
| [app](app/) | React screens, viem backend, kit and proof worker |
| [test](test/) | Foundry lifecycle tests, genuine proof fixtures and shared UI vector |
| [docs/reference](docs/reference/) | Independent Python vectors, SMR1 reference and original ERC-2429 proposal |
| [docs/notes](docs/notes/) | Design research and prior art |

## References

- **Origins.** [Ethereum EIPs PR #2429](https://github.com/ethereum/EIPs/pull/2429) · [Ethereum Magicians discussion](https://ethereum-magicians.org/t/social-recovery-using-address-book-merkle-proofs/3790) · [MultisigRecovery.sol in status-im/account-contracts](https://github.com/status-im/account-contracts/blob/5fe8d7679e54349699469d055e3d96e4b220e50e/contracts/account/MultisigRecovery.sol)
- **Account and signature standards.** [ERC-4337](https://eips.ethereum.org/EIPS/eip-4337) · [ERC-7579](https://eips.ethereum.org/EIPS/eip-7579) · [EIP-7702](https://eips.ethereum.org/EIPS/eip-7702) · [ERC-1271](https://eips.ethereum.org/EIPS/eip-1271) · [EIP-712](https://eips.ethereum.org/EIPS/eip-712)
- **Wallet recovery designs.** [Soul Wallet](https://github.com/Elytro-eth/soul-wallet-contract) · [Candide](https://docs.candide.dev/wallet/recovery/ux-api/#recovery-modules) · [ZK Email email-recovery](https://github.com/zkemail/email-recovery) · [ERC-7093](https://eips.ethereum.org/EIPS/eip-7093)
- **Distributed secret recovery.** [Vault12](https://vault12.com/technology/) · [Guardian Keyper](https://github.com/GuardianLabs/guardian-keyper)

## License

Original project code and documentation use [CC0-1.0](LICENSE). The generated verifier carries Aztec's [Apache-2.0 license](src/verifiers/generated/LICENSE-APACHE). The circuit artifact includes [MIT-licensed Noir standard library code](circuits/recovery/artifacts/LICENSE-Noir-MIT). The forge-std submodule is available under [MIT](lib/forge-std/LICENSE-MIT) or [Apache-2.0](lib/forge-std/LICENSE-APACHE).
