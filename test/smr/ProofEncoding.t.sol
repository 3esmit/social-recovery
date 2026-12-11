// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {IBBVerifier} from "../../src/verifiers/SMRVerifier.sol";
import {RealProofFixture} from "./RealProofFixture.sol";

contract ProofEncodingTest is RealProofFixture {
    uint256 private constant R = 21888242871839275222246405745257275088548364400416034343698204186575808495617;
    uint256 private constant Q = 21888242871839275222246405745257275088696311157297823662689037894645226208583;

    function testRejectsTruncatedAndExtendedProof() public view {
        string memory json = _fixture();
        uint256[10] memory inputs = _publicInputs(json);
        bytes memory proof = _proof(json);
        bytes4 errorSelector = bytes4(keccak256("ProofLengthWrongWithLogN(uint256,uint256,uint256)"));
        _rejectEncoding(bytes.concat(proof, hex"00"), inputs, errorSelector);
        assembly ("memory-safe") {
            mstore(proof, sub(mload(proof), 1))
        }
        _rejectEncoding(proof, inputs, errorSelector);
    }

    function testRejectsNoncanonicalPairingLimbs() public view {
        string memory json = _fixture();
        uint256[10] memory inputs = _publicInputs(json);
        bytes memory proof = _proof(json);
        bytes4 errorSelector = bytes4(keccak256("ValueGeLimbMax()"));
        _setWord(proof, 0, 1 << 136);
        _rejectEncoding(proof, inputs, errorSelector);
        _setWord(proof, 0, 0);
        _setWord(proof, 1, 1 << 120);
        _rejectEncoding(proof, inputs, errorSelector);
    }

    function testRejectsNoncanonicalCoordinateAndScalar() public view {
        string memory json = _fixture();
        uint256[10] memory inputs = _publicInputs(json);
        bytes memory proof = _proof(json);
        // Eight accumulator words precede the first affine point (Gemini masking commitment).
        _setWord(proof, 8, Q);
        _rejectEncoding(proof, inputs, bytes4(keccak256("ValueGeGroupOrder()")));
        // The first scalar is the Libra sum after ten affine commitments.
        proof = _proof(json);
        _setWord(proof, 8 + 2 * 10, R);
        _rejectEncoding(proof, inputs, bytes4(keccak256("ValueGeFieldOrder()")));
    }

    function testRejectsPointOutsideBn254Curve() public view {
        string memory json = _fixture();
        bytes memory proof = _proof(json);
        // In-range coordinates (1,1) fail y² = x³ + 3.
        _setWord(proof, 8, 1);
        _setWord(proof, 9, 1);
        assert(!adapter.verify(proof, _publicInputs(json)));
    }

    function _setWord(bytes memory proof, uint256 word, uint256 value) private pure {
        assert(word < proof.length / 32);
        assembly ("memory-safe") {
            mstore(add(add(proof, 32), mul(word, 32)), value)
        }
    }

    function _rejectEncoding(bytes memory proof, uint256[10] memory inputs, bytes4 expectedError) private view {
        bytes32[] memory words = new bytes32[](inputs.length);
        for (uint256 i; i < inputs.length; ++i) {
            words[i] = bytes32(inputs[i]);
        }
        (bool success, bytes memory result) =
            generatedVerifier.staticcall(abi.encodeCall(IBBVerifier.verify, (proof, words)));
        // The leading four bytes are the error selector. Length errors also carry ABI arguments.
        // forge-lint: disable-next-line(unsafe-typecast)
        assert(!success && result.length >= 4 && bytes4(result) == expectedError);
        assert(!adapter.verify(proof, inputs));
    }
}
