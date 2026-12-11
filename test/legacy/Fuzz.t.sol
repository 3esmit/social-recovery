// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {Vm} from "forge-std/Vm.sol";
import {MultisigRecovery} from "../../src/MultisigRecovery.sol";
import {IENS} from "../../src/interfaces/IENS.sol";
import {MerkleMultiProof} from "../../src/libraries/MerkleMultiProof.sol";
import {MockAccount} from "../mocks/MockAccount.sol";
import {RecoveryHelper} from "../utils/RecoveryHelper.sol";

contract RecoveryFuzzTest {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 private constant CURVE_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141;
    address private constant NEW_OWNER = address(0xb0b);

    MultisigRecovery private recovery;
    MockAccount private account;

    struct Roster {
        bytes32[] treeLeaves;
        bool[] selected;
        bytes32[] selectedLeaves;
        bytes32[] leafData;
        uint256 selectedWeight;
    }

    function setUp() public {
        recovery = new MultisigRecovery(IENS(address(0)));
        account = new MockAccount(recovery, address(this));
    }

    function testFuzzExecuteIffSelectedWeightMeetsThreshold(uint8 sizeSeed, uint16 mask, bytes32 weightSeed) public {
        Roster memory roster = _roster(1 + uint256(sizeSeed) % 16, mask, weightSeed);
        bytes32 root = RecoveryHelper.merkleRoot(roster.treeLeaves);
        bytes32 executeHash = RecoveryHelper.executeHash(
            RecoveryHelper.privateHash(bytes("fixture secret")), address(recovery), recovery.nonce(address(account))
        );
        bytes32 partialReveal = RecoveryHelper.partialReveal(executeHash);
        account.setupRecovery(RecoveryHelper.publicHash(partialReveal, root), 0);
        bytes memory callData = abi.encodeCall(MockAccount.recover, (NEW_OWNER));
        _approveSelected(roster, partialReveal, callData);

        bytes32[] memory proofs = new bytes32[](0);
        uint256[] memory indexes = new uint256[](0);
        if (roster.selectedLeaves.length == 0) {
            VM.expectRevert(MultisigRecovery.InvalidLeafData.selector);
        } else {
            (proofs, indexes) = RecoveryHelper.multiProof(roster.treeLeaves, roster.selected);
            assert(this.verify(root, roster.selectedLeaves, proofs, indexes));
            if (roster.selectedWeight < 100e18) VM.expectRevert(MultisigRecovery.InsufficientWeight.selector);
        }
        recovery.execute(executeHash, root, address(account), callData, roster.leafData, proofs, indexes);

        bool enough = roster.selectedWeight >= 100e18;
        assert(account.owner() == (enough ? NEW_OWNER : address(this)));
        assert(recovery.nonce(address(account)) == (enough ? 1 : 0));
    }

    function testFuzzProofRejectsSingleBitChange(uint8 sizeSeed, uint16 maskSeed, bytes32 weightSeed, uint8 bit)
        public
        view
    {
        uint256 size = 2 + uint256(sizeSeed) % 15;
        // A nonempty proper subset always has at least one proof node to mutate.
        uint256 mask = 1 + uint256(maskSeed) % ((uint256(1) << size) - 2);
        Roster memory roster = _roster(size, mask, weightSeed);
        bytes32 root = RecoveryHelper.merkleRoot(roster.treeLeaves);
        (bytes32[] memory proofs, uint256[] memory indexes) =
            RecoveryHelper.multiProof(roster.treeLeaves, roster.selected);
        assert(proofs.length > 0 && this.verify(root, roster.selectedLeaves, proofs, indexes));
        for (uint256 i; i < proofs.length; ++i) {
            bytes32 original = proofs[i];
            proofs[i] = original ^ bytes32(uint256(1) << bit);
            assert(!this.verify(root, roster.selectedLeaves, proofs, indexes));
            proofs[i] = original;
        }
    }

    function testFuzzPreSignedApprovalRequiresExpectedKey(uint256 keySeed, uint256 otherSeed, bytes32 partialReveal)
        public
    {
        uint256 key = 1 + keySeed % (CURVE_ORDER - 1);
        uint256 otherKey = 1 + otherSeed % (CURVE_ORDER - 1);
        VM.assume(key != otherKey);
        address signer = VM.addr(key);
        bytes32 leaf = RecoveryHelper.leafHash(signer, bytes32(0));
        bytes32 approval = RecoveryHelper.approveHash(
            leaf, partialReveal, address(account), abi.encodeCall(MockAccount.recover, (NEW_OWNER))
        );
        bytes32 digest = RecoveryHelper.signingHash(address(recovery), block.chainid, approval, bytes32(0));
        bytes memory invalid = _signature(otherKey, digest);
        VM.expectRevert(MultisigRecovery.InvalidSignature.selector);
        recovery.approvePreSigned(signer, approval, bytes32(0), invalid);
        assert(!recovery.approved(leaf, approval));

        recovery.approvePreSigned(signer, approval, bytes32(0), _signature(key, digest));
        assert(recovery.approved(leaf, approval));
    }

    function verify(bytes32 root, bytes32[] memory leaves, bytes32[] calldata proofs, uint256[] calldata indexes)
        external
        pure
        returns (bool)
    {
        return MerkleMultiProof.verify(root, leaves, proofs, indexes);
    }

    function _signature(uint256 key, bytes32 digest) private pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = VM.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function _roster(uint256 size, uint256 mask, bytes32 seed) private pure returns (Roster memory roster) {
        roster.selected = new bool[](size);
        uint256 count;
        for (uint256 i; i < size; ++i) {
            roster.selected[i] = mask & (uint256(1) << i) != 0;
            if (roster.selected[i]) ++count;
        }
        roster.treeLeaves = new bytes32[](size);
        roster.selectedLeaves = new bytes32[](count);
        roster.leafData = new bytes32[](2 * count);
        uint256 pos;
        for (uint256 i; i < size; ++i) {
            bytes32 id = RecoveryHelper.leafHash(VM.addr(i + 1), bytes32(0));
            // Scale weights with tree size so a random subset can fall on either side of 100e18.
            uint256 weight = uint256(keccak256(abi.encode(seed, i))) % (400e18 / size + 1);
            roster.treeLeaves[i] = RecoveryHelper.treeLeaf(id, weight);
            if (roster.selected[i]) {
                roster.selectedLeaves[pos] = roster.treeLeaves[i];
                roster.leafData[2 * pos] = id;
                roster.leafData[2 * pos + 1] = bytes32(weight);
                roster.selectedWeight += weight;
                ++pos;
            }
        }
    }

    function _approveSelected(Roster memory roster, bytes32 partialReveal, bytes memory callData) private {
        uint256 pos;
        for (uint256 i; i < roster.selected.length; ++i) {
            if (!roster.selected[i]) continue;
            bytes32 approval =
                RecoveryHelper.approveHash(roster.leafData[2 * pos], partialReveal, address(account), callData);
            VM.prank(VM.addr(i + 1));
            recovery.approve(approval, bytes32(0));
            ++pos;
        }
    }
}
