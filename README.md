# Password-gated social recovery for smart accounts

Lose your signing key? Ask your friends. This project brings the familiar “forgot password?” flow to smart accounts. You choose friends as guardians by wallet address or ENS name and give each a weight. To recover your own account, you need a normal password and enough wallet approvals to meet the threshold. Each guardian receives a private request and can approve without knowing who else you chose. Recovery never requires publishing the full address book. Control returns to a new key you hold, with no beneficiary or inheritance trigger.

**Unaudited prototype. Do not use with real funds.**

## Architecture

### Stage 1 — ERC-2429 Secret Multisig Recovery

The Solidity singleton implements the original ERC-2429 recovery flow. The owner commits to a secret hash and the Merkle root of a weighted guardian address book. After losing a key, the owner gives selected guardians a partial reveal derived from the secret. Guardians approve a specific call, either directly or by signing a message that someone else can relay. Approvals support ERC-1271 contract signers. [Implementation notes](docs/erc2429-implementation.md)

At execution, the requester supplies the per-recovery reveal, the root, and a Merkle multiproof for the approving entries. The contract checks their combined weight against the threshold and executes the approved call. The owner must configure recovery again after use. The original ERC-2429 proposal was closed without merging. [Deviations from ERC-2429](docs/erc2429-implementation.md#deviations-from-erc-2429) · [Security considerations](docs/erc2429-implementation.md#security-considerations)

### Stage 4 (in progress) — migrating to the new EIP

*Secret Multisig Account Recovery* is the canonical project specification for Stage 4. The current demo and its tests exercise ERC-2429. The migration plan maps the new requirements to the module, proof circuit, tests and app changes. [Canonical specification](docs/eip/eip-secret-recovery.md) · [Stage 4 migration plan](docs/stage4-plan.md)

The successor includes a Noir recovery circuit and a generated UltraHonk verifier compiled with Solidity 0.8.30. Foundry tests exercise genuine proofs for one and sixteen signers and a second recovery using the successor kit. [EIP conformance matrix](docs/eip/conformance.md) · [Proof tools, artifacts and reproduction commands](circuits/recovery/README.md)

In the draft, Argon2id derives a secret from the password and the owner keeps an encrypted recovery kit containing the weighted Merkle address book. If the owner chooses a guardian by ENS name, enrollment pins the resolved wallet address. Each approving guardian signs an EIP-712 request naming the new owner and the next recovery policy. Logos Messaging is an optional transport for encrypted, one-to-one invitations and replies.

```text
Password + encrypted kit -> Restore address book -> Ask selected friends to sign
                                                             |
Wallet signatures + proof of secret and weight <-------------+
  |
  v
Schedule recovery onchain
  |-- Current owner cancels -> Request ends
  `-- Delay passes -> Anyone can finalize and rotate owner and policy together
```

The zero-knowledge (ZK) proof shows that the requester knows the password-derived secret and that the signing guardians have enough combined weight. The module checks their wallet signatures onchain. Submitted signer addresses are public, so if every guardian signs, every address is visible. Individual weights, the threshold, Merkle paths, and the identities of guardians who abstain stay out of the request.

A preinstalled ERC-7579 executor enforces the delay and changes the owner through a compatible ERC-4337 account's recovery hook. An externally owned account can use the same flow by installing a compatible EIP-7702 delegate and enrolling before key loss. Recovery changes the delegate-managed owner. The original account key can still send transactions or replace the delegate.

The Stage 2 revision delays activation of new policies, keeps the active policy usable during a proposed replacement, and binds guardian approvals to its epoch. [Review findings](docs/eip/REVIEW-stage2.md) · [Draft changelog](docs/eip/CHANGES.md)

## Repository layout

| Path | Contents | Availability |
| --- | --- | --- |
| [docs/eip/](docs/eip/) | Canonical Stage 4 specification and revision history | Available |
| [docs/notes/](docs/notes/) | Research, prior art, and design decisions | Available |
| [docs/reference/](docs/reference/) | Original ERC-2429 text, successor draft interfaces, Python recovery kit and test vectors | Available |
| [src/](src/) | ERC-2429 singleton, interfaces, and libraries | Available |
| [test/](test/) | Recovery lifecycle, signature, multiproof, and fuzz tests | Available |
| [foundry.toml](foundry.toml) | Compiler and Foundry configuration | Available |
| [app/](app/) | Owner and guardian screens for Stage 1, wallet adapters and shared encoding tests | Available |

## Toolchain

Stage 1 uses Solidity **0.9.0** (`e1c1dafd`), released on 2026-12-08. Foundry targets the Prague EVM. The recovery guard uses EIP-1153 transient storage. [Foundry configuration](foundry.toml) · [Solidity release announcement](https://www.soliditylang.org/blog/2026/12/08/solidity-0.9.0-release-announcement/)

Install Forge with `foundryup`. Clone recursively to initialize forge-std, a git submodule pinned at `0f3a88a`. For an existing checkout, run `git submodule update --init` from the repository root. [Foundry installation guide](https://www.getfoundry.sh/introduction/installation/)

```sh
git clone --recursive https://github.com/3esmit/social-recovery.git
cd social-recovery
forge build
forge test -vv
forge fmt --check
forge snapshot --check
```

Stage 1 has 67 tests across nine suites, including three fuzz properties and a stateful recovery invariant. The shared browser vector adds a 68th Foundry test. Run `forge snapshot` to regenerate the [gas snapshot](.gas-snapshot) after an intentional change.

## Local browser demo

Install Foundry (`forge`, `cast`, `anvil`), Node.js and npm. The locked app dependencies support Node.js 22 from 22.22.2, Node.js 24 from 24.15.0, and Node.js 26 or later. Run these commands from the repository root.

```sh
npm --prefix app ci
./scripts/dev-local.sh
```

Open [the demo at localhost:5173](http://localhost:5173). The launcher starts a disposable Anvil chain on port 8545, deploys the ERC-2429 singleton and demo account, writes `app/public/deployments/31337.json`, and starts Vite. Ctrl-C stops the demo. Restarting it creates a fresh chain. The demo wallet uses publicly known test keys. Use disposable data on this local chain.

| Demo wallet | Role |
| --- | --- |
| Anvil #0 | Original owner of the demo smart account |
| Anvil #1 | Friend enrolled as `0x70997970C51812dc3A010C7d01b50e0d17dc79C8` |
| Anvil #2 | Friend enrolled as `0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC` |
| Anvil #3 | Friend enrolled as `carol.eth` |
| Anvil #4 | New owner after recovery |

1. From **Your account**, choose **Protect my account**. Open **Connect wallet** and select Anvil #0 under **Demo wallet (local test chain only)**. Add the three friends above with 50 points each. Any two can approve a recovery. Confirm the setup, download the encrypted kit and confirm you saved it.
2. Open **Recover my account**, unlock the kit and switch the demo wallet to Anvil #4. Choose **My connected wallet** as the new owner. Send each friend their own invitation. Keep the tab open while collecting replies. You can switch between the owner and guardian pages and change demo wallets in that tab. **Check protection** shows the active setup and any change waiting for activation.
3. On **A friend asked me to help**, paste an invitation and select that friend's demo wallet. Confirm the request with the requester. An onchain approval appears in the owner's view automatically. A signed reply must be sent back and checked there.
4. Select approvals worth at least 100 points and choose **Recover now**. The app checks the confirmed owner change. Set up new protection and save its kit after a successful recovery.

The demo reuses the Stage 1 ENS and account mocks. Owner setup and cancellation go through the account's authenticated forwarding methods. The UI uses a backend interface for reads, signature checks and transactions. To point the app at another compatible Stage 1 deployment, set `VITE_RECOVERY_CHAIN_ID`, `VITE_RECOVERY_RPC_URL` and `VITE_RECOVERY_CONTRACT` when building. `VITE_RECOVERY_NETWORK_NAME` and the default smart account `VITE_RECOVERY_ACCOUNT` are optional. A static host must serve `index.html` for direct visits to `/owner/*` and `/guardian`.

## End-to-end tests

**Browser.** Stop any running demo first so ports 5173 and 8545 are free. Install Chromium once, then run the test from the repository root. Playwright starts a fresh deployment, opens separate owner and guardian sessions, and verifies the new owner onchain. The test saves six screenshots in [app/e2e/screenshots](app/e2e/screenshots/).

```sh
export PLAYWRIGHT_BROWSERS_PATH=/tmp/pw-browsers
(cd app && npx playwright install chromium --with-deps)
npm --prefix app run e2e
```

![The guardian reviews the requested change of owner and confirms it with their friend.](app/e2e/screenshots/guardian-approve.png)

![The owner tracks friends’ approvals against the 100 points needed to recover.](app/e2e/screenshots/recover-progress.png)

**Viem.** Start `./scripts/dev-local.sh` on a fresh chain. Once deployment finishes, run the following command from the repository root in a second terminal. It sets up the demo account from Anvil #0, combines a direct approval from #1 with a relayed signature from `carol.eth` (#3), and checks that control passed to #4. To repeat the test, restart the launcher first.

```sh
node scripts/e2e-recover.mjs
```

## Kit and guardian links

**Password and kit.** ERC-2429 leaves secret derivation to clients. This client derives 32 bytes of secret data from the NFC-normalized password and a random 16-byte salt using Argon2id (64 MiB, three iterations, one lane by default). Import enforces at least 19 MiB and two iterations. The contract sees the commitment at setup and its execution opening at recovery. It never receives the password. The encrypted kit preserves the address book, weights, nonce and derivation settings. AES-256-GCM uses a separately salted, domain-separated key. Keep the kit somewhere accessible after device loss. An exported kit permits offline password guessing.

Kits created by the setup screen also save the partial reveal inside the encrypted file. This lets the recovery screen check the active commitment and invite friends before deriving the execution opening. For an older kit without this field, paste a guardian invitation from the same enrollment when prompted. If you have no such invitation and still control the account, set up protection again and save the new kit.

**Guardian links.** Requests and responses use versioned URL fragments. The fragment stays out of the HTTP request, but anyone with the link can read its fields. A request identifies the destination and exact calldata. It omits the address book, weights and secret opening. Injected wallets approve onchain. The local demo wallet can also sign the exact ERC-2429 digest for relaying. Ordinary wallet message signing adds a prefix that changes that digest.

**Shared vectors.** Both Foundry and Vitest read the same [ERC-2429 fixture](test/vectors/erc2429-ui.json). To regenerate it with Python 3 and Foundry's `cast`, then check both implementations, run the following from the repository root. The fixed secret and signing key in this fixture are public test data.

```sh
python3 scripts/generate-ui-vectors.py
forge test --match-path test/legacy/UiVectors.t.sol
npm --prefix app test
```

After a contract ABI change, run `forge build` followed by `npm --prefix app run generate:abi`. The app imports the generated ABI from its ERC-2429 backend.

## Roadmap

| Stage | Status | Deliverable |
| --- | --- | --- |
| 0 | Done | Set up the repository, collect references, and document the project. |
| 1 | Done | Implement ERC-2429, test the recovery flow, and document the security review. |
| 2 | Done | Revise the successor EIP draft and reference artifacts using lessons from ERC-2429. |
| 3 | Done | Owner and guardian screens for ERC-2429, with Chromium and viem end-to-end recovery tests on Anvil. |
| 4 | In progress | Adopt the new EIP, then migrate the contracts, proof system, tests, UI and demo. [Migration plan](docs/stage4-plan.md) |

## References

- **Origins.** [Ethereum EIPs PR #2429](https://github.com/ethereum/EIPs/pull/2429) · [Ethereum Magicians discussion](https://ethereum-magicians.org/t/social-recovery-using-address-book-merkle-proofs/3790) · [MultisigRecovery.sol in status-im/account-contracts](https://github.com/status-im/account-contracts/blob/5fe8d7679e54349699469d055e3d96e4b220e50e/contracts/account/MultisigRecovery.sol)
- **Account and signature standards.** [ERC-4337](https://eips.ethereum.org/EIPS/eip-4337) · [ERC-7579](https://eips.ethereum.org/EIPS/eip-7579) · [EIP-7702](https://eips.ethereum.org/EIPS/eip-7702) · [ERC-1271](https://eips.ethereum.org/EIPS/eip-1271) · [EIP-712](https://eips.ethereum.org/EIPS/eip-712)
- **Wallet recovery designs.** [Soul Wallet](https://github.com/Elytro-eth/soul-wallet-contract) · [Candide](https://docs.candide.dev/wallet/recovery/ux-api/#recovery-modules) · [ZK Email email-recovery](https://github.com/zkemail/email-recovery) · [ERC-7093](https://eips.ethereum.org/EIPS/eip-7093)
- **Distributed secret recovery.** [Vault12](https://vault12.com/technology/) · [Guardian Keyper](https://github.com/GuardianLabs/guardian-keyper)

## License

Original project code and documentation use [CC0-1.0](LICENSE). The generated verifier carries Aztec's [Apache-2.0 license](src/verifiers/generated/LICENSE-APACHE). The circuit artifact includes [MIT-licensed Noir standard library code](circuits/recovery/artifacts/LICENSE-Noir-MIT). The forge-std submodule is available under [MIT](lib/forge-std/LICENSE-MIT) or [Apache-2.0](lib/forge-std/LICENSE-APACHE).
