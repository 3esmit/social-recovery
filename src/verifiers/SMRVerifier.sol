// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {ISMRVerifier} from "./ISMRVerifier.sol";
import {SMRStaticCall} from "../libraries/SMRStaticCall.sol";

/// @dev ABI emitted by the optimized Barretenberg EVM verifier generator.
interface IBBVerifier {
    function verify(bytes calldata proof, bytes32[] calldata publicInputs) external view returns (bool);
}

/// @notice Adapts the ten EIP limbs to an immutable deployment of a generated verifier.
/// @dev Deploy with the manifest's bb 6.1.0 optimized Keccak-ZK verifier. Its embedded key
/// fixes the proof length. Its decoder checks the BN254 scalar and coordinate bounds and the
/// 136/120-bit accumulator limbs. Its checked EC precompiles validate points. The adapter
/// supplies the ten application limbs separately from these opaque proof bytes.
contract SMRVerifier is ISMRVerifier {
    // Keep the deployment readbacks in the same style as the module's verifier() getter.
    // forge-lint: disable-next-line(screaming-snake-case-immutable)
    address public immutable generatedVerifier;
    // forge-lint: disable-next-line(screaming-snake-case-immutable)
    bytes32 public immutable generatedVerifierCodeHash;

    error MissingVerifierCode();

    constructor(address generatedVerifier_) {
        require(generatedVerifier_.code.length != 0, MissingVerifierCode());
        generatedVerifier = generatedVerifier_;
        generatedVerifierCodeHash = generatedVerifier_.codehash;
    }

    function verify(bytes calldata proof, uint256[10] calldata inputs) external view override returns (bool) {
        if (generatedVerifier.codehash != generatedVerifierCodeHash) return false;
        bytes32[] memory publicInputs = new bytes32[](inputs.length);
        for (uint256 i; i < inputs.length; ++i) {
            if (inputs[i] > type(uint128).max) return false;
            publicInputs[i] = bytes32(inputs[i]);
        }
        (bool valid, bytes32 reply) =
            SMRStaticCall.word(generatedVerifier, abi.encodeCall(IBBVerifier.verify, (proof, publicInputs)));
        return valid && reply == bytes32(uint256(1));
    }
}
