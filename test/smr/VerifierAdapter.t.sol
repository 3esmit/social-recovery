// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {Vm} from "forge-std/Vm.sol";
import {SMRVerifier} from "../../src/verifiers/SMRVerifier.sol";

contract AdapterTestTarget {}

contract VerifierAdapterTest {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    bytes4 private constant BB_VERIFY = bytes4(keccak256("verify(bytes,bytes32[])"));
    address private generated;
    SMRVerifier private adapter;

    function setUp() public {
        generated = address(new AdapterTestTarget());
        adapter = new SMRVerifier(generated);
    }

    function testForwardsExactOpaqueProofAndTenOrderedWords() public {
        uint256[10] memory limbs;
        bytes32[] memory words = new bytes32[](10);
        for (uint256 i; i < 10; ++i) {
            limbs[i] = type(uint128).max - i;
            words[i] = bytes32(limbs[i]);
        }
        bytes memory proof = hex"123456";
        bytes memory expected = abi.encodeWithSelector(BB_VERIFY, proof, words);
        VM.expectCall(generated, expected);
        VM.mockCall(generated, expected, abi.encode(true));
        VM.assertTrue(adapter.verify(proof, limbs));
    }

    function testRejectsOversizedLimbEvenWhenUnderlyingWouldAccept() public {
        uint256[10] memory limbs;
        limbs[9] = 1 << 128;
        VM.mockCall(generated, abi.encodePacked(BB_VERIFY), abi.encode(true));
        VM.assertFalse(adapter.verify("", limbs));
    }

    function testRejectsFailedAndNoncanonicalVerifierResponses() public {
        uint256[10] memory limbs;
        bytes memory selector = abi.encodePacked(BB_VERIFY);
        VM.mockCall(generated, selector, abi.encode(false));
        VM.assertFalse(adapter.verify("", limbs));
        VM.mockCall(generated, selector, abi.encode(uint256(2)));
        VM.assertFalse(adapter.verify("", limbs));
        VM.mockCall(generated, selector, hex"01");
        VM.assertFalse(adapter.verify("", limbs));
        VM.mockCall(generated, selector, abi.encode(true, true));
        VM.assertFalse(adapter.verify("", limbs));
        VM.mockCallRevert(generated, selector, hex"deadbeef");
        VM.assertFalse(adapter.verify("", limbs));
    }

    function testRequiresCodeAndPinsGeneratedRuntime() public {
        VM.expectRevert(SMRVerifier.MissingVerifierCode.selector);
        new SMRVerifier(address(0));
        VM.assertEq(adapter.generatedVerifier(), generated);
        VM.assertEq(adapter.generatedVerifierCodeHash(), generated.codehash);

        VM.etch(generated, hex"00");
        VM.mockCall(generated, abi.encodePacked(BB_VERIFY), abi.encode(true));
        uint256[10] memory limbs;
        VM.assertFalse(adapter.verify("", limbs));
    }
}
