// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {ISecretMultisigRecovery as SMR} from "../../src/interfaces/ISecretMultisigRecovery.sol";
import {RealProofFixture} from "./RealProofFixture.sol";

/// @dev Each benchmark starts from a fresh test transaction. The snapshot counts the
/// prepared module call and its test dispatch. Transaction intrinsic gas is excluded.
abstract contract SMRGasFixture is RealProofFixture {
    bytes internal callData;

    function _measureCall() internal {
        VM.pauseGasMetering();
        bytes memory payload = callData;
        address target = address(module);
        VM.resumeGasMetering();
        (bool success,) = target.call(payload);
        require(success, "benchmark call failed");
    }
}

contract SMRActivateGasTest is SMRGasFixture {
    function setUp() public override {
        string memory json = _fixture();
        _deployFixture(json);
        SMR.Policy memory policy = _policy(json);
        host.installModule(2, address(module), abi.encode(policy));
        (uint64 targetEpoch,, uint48 activateAfter) = module.pendingPolicyOf(address(host));
        VM.warp(activateAfter);
        callData = abi.encodeCall(SMR.activatePolicy, (address(host), targetEpoch, policy));
    }

    function testGasActivatePolicy() public {
        _measureCall();
    }
}

contract SMRScheduleGasTest is SMRGasFixture {
    function setUp() public override {
        super.setUp();
        string memory json = _fixture();
        callData = abi.encodeCall(
            SMR.schedule, (_request(json), _approvals(json), VM.parseJsonBytes32(json, ".tag"), _proof(json))
        );
    }

    function testGasScheduleTwoSignerGenuineProof() public {
        _measureCall();
    }
}

contract SMRFinalizeGasTest is SMRGasFixture {
    function setUp() public override {
        super.setUp();
        string memory json = _fixture();
        SMR.Recovery memory request = _request(json);
        module.schedule(request, _approvals(json), VM.parseJsonBytes32(json, ".tag"), _proof(json));
        (, uint48 executeAfter,) = module.pendingOf(address(host));
        VM.warp(executeAfter);
        callData = abi.encodeCall(SMR.finalize, (request));
    }

    function testGasFinalizeRecovery() public {
        _measureCall();
    }
}
