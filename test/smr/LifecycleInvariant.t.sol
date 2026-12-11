// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {StdInvariant} from "forge-std/StdInvariant.sol";
import {SMRDemoAccount} from "../../src/demo/SMRDemoAccount.sol";
import {ISecretMultisigRecovery as SMR} from "../../src/interfaces/ISecretMultisigRecovery.sol";
import {SMRFixture} from "./SMRFixture.sol";

/// @dev Two hosts share one module. Expected state comes from successful actions and the clock.
contract LifecycleHandler is SMRFixture {
    struct Model {
        SMRDemoAccount account;
        address managedOwner;
        bool installed;
        uint64 epoch;
        uint64 nonce;
        SMR.Policy active;
        SMR.Policy proposed;
        uint256 activateAfter;
        // Retain the last admitted request for replay attempts, even after removing the module.
        SMR.Recovery lastAdmission;
        uint256 executeAfter;
    }

    Model[2] private models;
    mapping(address => mapping(uint64 => mapping(uint64 => bool))) private admitted;
    uint128 private serial;

    function setUp() public override {
        super.setUp();
        models[0].account = host;
        models[1].account = new SMRDemoAccount(owner);
        models[0].managedOwner = owner;
        models[1].managedOwner = owner;
        propose(0);
        propose(1);
        advanceTime(DELAY);
        activate(0);
        activate(1);
        schedule(0);
        propose(0);
    }

    function propose(uint8 index) public {
        Model storage m = models[index % 2];
        SMR.Policy memory candidate = _freshPolicy();
        if (m.installed) {
            _callAsOwner(m, abi.encodeCall(SMR.replacePolicy, (candidate)));
        } else {
            VM.prank(m.managedOwner);
            m.account.installModule(2, address(module), abi.encode(candidate));
            m.installed = true;
        }
        m.proposed = candidate;
        m.activateAfter = block.timestamp + DELAY;
    }

    function cancelProposal(uint8 index) external {
        Model storage m = models[index % 2];
        if (m.activateAfter == 0) return;
        _callAsOwner(m, abi.encodeCall(SMR.cancelPolicyChange, (m.epoch + 1, m.proposed)));
        _clearProposal(m);
    }

    function activate(uint8 index) public {
        Model storage m = models[index % 2];
        if (m.activateAfter == 0) return;
        if (m.executeAfter != 0 || block.timestamp < m.activateAfter) {
            VM.expectRevert(m.executeAfter != 0 ? SMR.InvalidState.selector : SMR.OutsideWindow.selector);
            module.activatePolicy(address(m.account), m.epoch + 1, m.proposed);
            return;
        }
        module.activatePolicy(address(m.account), m.epoch + 1, m.proposed);
        m.active = m.proposed;
        ++m.epoch;
        m.nonce = 0;
        _clearProposal(m);
    }

    function uninstall(uint8 index) external {
        Model storage m = models[index % 2];
        if (!m.installed) return;
        VM.prank(m.managedOwner);
        m.account.uninstallModule(2, address(module), hex"01");
        m.installed = false;
        m.nonce = 0;
        m.executeAfter = 0;
        delete m.active;
        _clearProposal(m);
    }

    function invalidate(uint8 index) external {
        Model storage m = models[index % 2];
        if (m.active.commitment == 0 || m.executeAfter != 0) {
            VM.expectRevert(SMR.InvalidState.selector);
            _callAsOwner(m, abi.encodeCall(SMR.invalidateApprovals, ()));
            return;
        }
        _callAsOwner(m, abi.encodeCall(SMR.invalidateApprovals, ()));
        ++m.nonce;
    }

    function schedule(uint8 index) public {
        Model storage m = models[index % 2];
        SMR.Policy memory next = _freshPolicy();
        SMR.Recovery memory request = SMR.Recovery({
            account: address(m.account),
            epoch: m.epoch,
            nonce: m.nonce,
            newOwner: m.managedOwner == NEW_OWNER ? owner : NEW_OWNER,
            nextCommitment: next.commitment,
            nextSalt: next.salt,
            validUntil: type(uint48).max
        });
        SMR.Approval[] memory approvals = _approvals(request);
        if (m.active.commitment == 0 || m.executeAfter != 0) {
            // Even a fresh, correctly signed request at the next nonce cannot overwrite the queue.
            VM.expectRevert(SMR.InvalidState.selector);
            module.schedule(request, approvals, TAG, PROOF);
            return;
        }
        module.schedule(request, approvals, TAG, PROOF);
        assert(!admitted[request.account][request.epoch][request.nonce]);
        admitted[request.account][request.epoch][request.nonce] = true;
        ++m.nonce;
        m.lastAdmission = request;
        m.executeAfter = block.timestamp + DELAY;
    }

    function replayAdmission(uint8 index) external {
        Model storage m = models[index % 2];
        SMR.Recovery memory previous = m.lastAdmission;
        if (previous.account == address(0)) return;
        SMR.Approval[] memory approvals = _approvals(previous);
        bool idle = m.active.commitment != 0 && m.executeAfter == 0;
        VM.expectRevert(idle ? SMR.InvalidRequest.selector : SMR.InvalidState.selector);
        module.schedule(previous, approvals, TAG, PROOF);
    }

    function veto(uint8 index) external {
        Model storage m = models[index % 2];
        if (m.executeAfter == 0) return;
        _callAsOwner(m, abi.encodeCall(SMR.cancel, (_digest(m.lastAdmission))));
        m.executeAfter = 0;
    }

    function expire(uint8 index) external {
        Model storage m = models[index % 2];
        if (m.executeAfter == 0) return;
        bytes32 digest = _digest(m.lastAdmission);
        if (block.timestamp <= m.executeAfter + 7 days) {
            VM.expectRevert(SMR.OutsideWindow.selector);
            module.expire(address(m.account), digest);
            return;
        }
        module.expire(address(m.account), digest);
        m.executeAfter = 0;
    }

    function finalize(uint8 index) external {
        Model storage m = models[index % 2];
        if (m.executeAfter == 0) return;
        SMR.Recovery memory request = m.lastAdmission;
        if (block.timestamp < m.executeAfter || block.timestamp > m.executeAfter + 7 days) {
            VM.expectRevert(SMR.OutsideWindow.selector);
            module.finalize(request);
            return;
        }
        module.finalize(request);
        m.managedOwner = request.newOwner;
        m.active = SMR.Policy({commitment: request.nextCommitment, salt: request.nextSalt});
        ++m.epoch;
        m.nonce = 0;
        m.executeAfter = 0;
        _clearProposal(m);
    }

    function advanceTime(uint48 elapsed) public {
        VM.warp(block.timestamp + elapsed % (8 days + 2));
    }

    function checkState() external view {
        for (uint256 i; i < models.length; ++i) {
            Model storage m = models[i];
            address account = address(m.account);
            assert(m.account.recoveryOwner() == m.managedOwner);
            assert(m.account.isModuleInstalled(2, address(module), "") == m.installed);
            (uint64 epoch, uint64 nonce, SMR.Policy memory active) = module.policyOf(account);
            assert(epoch == m.epoch && nonce == m.nonce);
            assert(active.commitment == m.active.commitment && active.salt == m.active.salt);
            (uint64 target, SMR.Policy memory proposed, uint48 time) = module.pendingPolicyOf(account);
            assert(target == (m.activateAfter == 0 ? 0 : m.epoch + 1) && time == m.activateAfter);
            assert(proposed.commitment == m.proposed.commitment && proposed.salt == m.proposed.salt);
            (bytes32 digest, uint48 start, uint48 end) = module.pendingOf(account);
            assert(start == m.executeAfter);
            if (m.executeAfter == 0) {
                assert(digest == 0 && end == 0);
            } else {
                assert(digest == _digest(m.lastAdmission) && end == m.executeAfter + 7 days);
            }
        }
    }

    function _freshPolicy() private returns (SMR.Policy memory) {
        ++serial;
        return SMR.Policy({commitment: bytes32(uint256(serial)), salt: bytes16(serial)});
    }

    function _callAsOwner(Model storage m, bytes memory data) private {
        VM.prank(m.managedOwner);
        m.account.execute(bytes32(0), abi.encodePacked(address(module), uint256(0), data));
    }

    function _clearProposal(Model storage m) private {
        delete m.proposed;
        m.activateAfter = 0;
    }
}

contract SMRLifecycleInvariantTest is StdInvariant {
    LifecycleHandler private handler;

    function setUp() public {
        handler = new LifecycleHandler();
        handler.setUp();
        targetContract(address(handler));
        bytes4[] memory excluded = new bytes4[](1);
        excluded[0] = handler.setUp.selector;
        excludeSelector(FuzzSelector({addr: address(handler), selectors: excluded}));
    }

    /// forge-config: default.invariant.runs = 128
    /// forge-config: default.invariant.depth = 64
    /// forge-config: default.invariant.fail-on-revert = true
    function invariant_lifecycleMatchesModelForBothAccounts() public view {
        handler.checkState();
    }

    // Seeded host 0 has both queues. Exercise before/inside/after-window outcomes and cleanup explicitly.
    function testModelTracksReplayWindowAndUninstallAcrossEpochs() public {
        handler.finalize(0);
        handler.advanceTime(1 days);
        handler.finalize(0);
        handler.checkState();

        handler.schedule(0);
        handler.schedule(1);
        handler.advanceTime(8 days + 1);
        handler.finalize(0);
        handler.expire(0);
        handler.replayAdmission(0);
        handler.checkState();

        handler.propose(1);
        handler.uninstall(1);
        handler.checkState();
        handler.propose(1);
        handler.advanceTime(1 days);
        handler.activate(1);
        handler.replayAdmission(1);
        handler.checkState();
    }
}
