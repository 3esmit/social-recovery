# Password-gated social recovery for smart accounts

Lose your signing key? Ask your friends. This project brings the familiar “forgot password?” flow to smart accounts. You choose friends as guardians by wallet address or ENS name and give each a weight. To recover your own account, you need a normal password and enough wallet approvals to meet the threshold. Each guardian receives a private request and can approve without knowing who else you chose. Recovery never requires publishing the full address book. Control returns to a new key you hold, with no beneficiary or inheritance trigger.

**Unaudited prototype. Do not use with real funds.**

## Architecture

### Stage 1 — ERC-2429 Secret Multisig Recovery

The Solidity singleton implements the original ERC-2429 recovery flow. The owner commits to a secret hash and the Merkle root of a weighted guardian address book. After losing a key, the owner gives selected guardians a partial reveal derived from the secret. Guardians approve a specific call, either directly or by signing a message that someone else can relay. Approvals support ERC-1271 contract signers. [Implementation notes](docs/erc2429-implementation.md)

At execution, the requester supplies the per-recovery reveal, the root, and a Merkle multiproof for the approving entries. The contract checks their combined weight against the threshold and executes the approved call. The owner must configure recovery again after use. The original ERC-2429 proposal was closed without merging. [Deviations from ERC-2429](docs/erc2429-implementation.md#deviations-from-erc-2429) · [Security considerations](docs/erc2429-implementation.md#security-considerations)

### Successor draft — zero-knowledge recovery

In the draft, Argon2id derives a secret from the password and the owner keeps an encrypted recovery kit containing the weighted Merkle address book. If the owner chooses a guardian by ENS name, enrollment pins the resolved wallet address. Each approving guardian signs an EIP-712 request naming the new owner and the next recovery policy. Logos Messaging is an optional transport for encrypted, one-to-one invitations and replies. [Successor draft](docs/eip-draft/eip-secret-recovery.md)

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

The Stage 2 revision delays activation of new policies, keeps the active policy usable during a proposed replacement, and binds guardian approvals to its epoch. [Review findings](docs/eip-draft/REVIEW-stage2.md) · [Draft changelog](docs/eip-draft/CHANGES.md)

## Repository layout

| Path | Contents | Availability |
| --- | --- | --- |
| [docs/eip-draft/](docs/eip-draft/) | Successor EIP draft | Available |
| [docs/notes/](docs/notes/) | Research, prior art, and design decisions | Available |
| [docs/reference/](docs/reference/) | Original ERC-2429 text, successor draft interfaces, Python recovery kit and test vectors | Available |
| [src/](src/) | ERC-2429 singleton, interfaces, and libraries | Available |
| [test/](test/) | Recovery lifecycle, signature, multiproof, and fuzz tests | Available |
| [foundry.toml](foundry.toml) | Compiler and Foundry configuration | Available |
| `ui/` | Owner and guardian interfaces | Planned for stage 3 |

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

Stage 1 has 67 tests across nine suites, including three fuzz properties and a stateful recovery invariant. Run `forge snapshot` to regenerate the [gas snapshot](.gas-snapshot) after an intentional change.

## Roadmap

| Stage | Status | Deliverable |
| --- | --- | --- |
| 0 | Done | Set up the repository, collect references, and document the project. |
| 1 | Done | Implement ERC-2429, test the recovery flow, and document the security review. |
| 2 | Done | Revise the successor EIP draft and reference artifacts using lessons from ERC-2429. |
| 3 | Planned | Build a GUI where owners set a password, choose guardians, and request recovery. Guardians receive and approve requests in their own view. |
| 4 | Planned | Migrate the contracts, tests, and UI to the ZK model and publish the new EIP in `docs/`. |

## References

- **Origins.** [Ethereum EIPs PR #2429](https://github.com/ethereum/EIPs/pull/2429) · [Ethereum Magicians discussion](https://ethereum-magicians.org/t/social-recovery-using-address-book-merkle-proofs/3790) · [MultisigRecovery.sol in status-im/account-contracts](https://github.com/status-im/account-contracts/blob/5fe8d7679e54349699469d055e3d96e4b220e50e/contracts/account/MultisigRecovery.sol)
- **Account and signature standards.** [ERC-4337](https://eips.ethereum.org/EIPS/eip-4337) · [ERC-7579](https://eips.ethereum.org/EIPS/eip-7579) · [EIP-7702](https://eips.ethereum.org/EIPS/eip-7702) · [ERC-1271](https://eips.ethereum.org/EIPS/eip-1271) · [EIP-712](https://eips.ethereum.org/EIPS/eip-712)
- **Wallet recovery designs.** [Soul Wallet](https://github.com/Elytro-eth/soul-wallet-contract) · [Candide](https://docs.candide.dev/wallet/recovery/ux-api/#recovery-modules) · [ZK Email email-recovery](https://github.com/zkemail/email-recovery) · [ERC-7093](https://eips.ethereum.org/EIPS/eip-7093)
- **Distributed secret recovery.** [Vault12](https://vault12.com/technology/) · [Guardian Keyper](https://github.com/GuardianLabs/guardian-keyper)

## License

Project code and documentation use [CC0-1.0](LICENSE). The forge-std submodule is available under [MIT](lib/forge-std/LICENSE-MIT) or [Apache-2.0](lib/forge-std/LICENSE-APACHE).
