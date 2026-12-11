// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {Vm} from "forge-std/Vm.sol";
import {ISecretMultisigRecovery as SMR} from "../../src/interfaces/ISecretMultisigRecovery.sol";
import {SMRHash} from "../../src/libraries/SMRHash.sol";

// Run the production domain-dependent helpers at the published chain ID and module address.
contract SMRVectorDomain {
    function scope(address account, uint64 epoch, bytes16 salt) external view returns (bytes32) {
        return SMRHash.scope(account, epoch, salt);
    }

    function digest(SMR.Recovery calldata request) external view returns (bytes32) {
        return SMRHash.digest(request);
    }
}

contract SMRUiVectorsTest {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    struct Guardian {
        uint8 slot;
        uint8 kind;
        address signer;
        uint16 weight;
        bytes32 blind;
        bytes32 leaf;
    }

    SMRVectorDomain private domain;

    function setUp() public {
        string memory json = _vector();
        VM.chainId(VM.parseJsonUint(json, ".chainId"));
        domain = SMRVectorDomain(VM.parseJsonAddress(json, ".module"));
        VM.etch(address(domain), type(SMRVectorDomain).runtimeCode);
    }

    function _vector() private view returns (string memory) {
        // forge-lint: disable-next-line(unsafe-cheatcode)
        return VM.readFile("test/vectors/smr-ui.json");
    }

    function _request(string memory json) private pure returns (SMR.Recovery memory) {
        return
            abi.decode(
                VM.parseJsonType(json, ".request", VM.parseJsonString(json, ".eip712.primaryType")), (SMR.Recovery)
            );
    }

    function _approvals(string memory json) private pure returns (SMR.Approval[] memory) {
        return abi.decode(
            VM.parseJsonTypeArray(json, ".approvals", "Approval(uint8 kind,address signer,bytes signature)"),
            (SMR.Approval[])
        );
    }

    function _guardians(string memory json, string memory prefix) private pure returns (Guardian[] memory) {
        bytes memory records = VM.parseJsonTypeArray(
            json,
            string.concat(prefix, ".guardians"),
            "JsonGuardian(uint8 slot,uint8 kind,address address,uint16 weight,bytes32 blind,bytes32 leaf)"
        );
        return abi.decode(records, (Guardian[]));
    }

    function _record(Guardian memory g) private pure returns (bytes memory) {
        return abi.encodePacked(hex"01", g.kind, g.signer, g.weight, g.blind);
    }

    function _tree(Guardian[] memory roster, bytes32 empty) private pure returns (bytes32[128] memory nodes) {
        for (uint256 i = 64; i < 128; ++i) {
            nodes[i] = empty;
        }
        for (uint256 i; i < roster.length; ++i) {
            Guardian memory g = roster[i];
            require(g.slot < 64 && nodes[64 + g.slot] == empty, "guardian slots must be distinct");
            nodes[64 + g.slot] = sha256(_record(g));
            VM.assertEq(nodes[64 + g.slot], g.leaf);
        }
        for (uint256 i = 63; i > 0; --i) {
            nodes[i] = sha256(abi.encodePacked(hex"03", nodes[2 * i], nodes[2 * i + 1]));
        }
    }

    function _policy(string memory json, string memory prefix, bytes32 scope, bytes32 expectedC)
        private
        pure
        returns (bytes32[128] memory nodes)
    {
        bytes32 master = VM.parseJsonBytes32(json, string.concat(prefix, ".master"));
        bytes32 key = sha256(abi.encodePacked(hex"08", master));
        VM.assertEq(key, VM.parseJsonBytes32(json, string.concat(prefix, ".key")));
        VM.assertEq(scope, VM.parseJsonBytes32(json, string.concat(prefix, ".scope")));
        VM.assertEq(
            sha256(abi.encodePacked(hex"07", master, scope)),
            VM.parseJsonBytes32(json, string.concat(prefix, ".backupKey"))
        );
        uint32 threshold = abi.decode(VM.parseJsonType(json, string.concat(prefix, ".threshold"), "uint32"), (uint32));
        nodes = _tree(_guardians(json, prefix), sha256(hex"02"));
        VM.assertEq(nodes[1], VM.parseJsonBytes32(json, string.concat(prefix, ".root")));
        VM.assertEq(sha256(abi.encodePacked(hex"04", scope, key, nodes[1], threshold)), expectedC);
    }

    function testSharedKeysTreeAndSuccessorCommitment() public view {
        string memory json = _vector();
        // The Python reference runs Argon2id. Anchor its output to the published EIP test case.
        VM.assertEq(VM.parseJsonString(json, ".kdf.algorithm"), "Argon2id");
        VM.assertEq(VM.parseJsonUint(json, ".kdf.version"), 19);
        VM.assertEq(VM.parseJsonUint(json, ".kdf.memoryKiB"), 65536);
        VM.assertEq(VM.parseJsonUint(json, ".kdf.iterations"), 3);
        VM.assertEq(VM.parseJsonUint(json, ".kdf.parallelism"), 4);
        VM.assertEq(VM.parseJsonUint(json, ".kdf.outputBytes"), 32);
        VM.assertEq(
            VM.parseJsonBytes32(json, ".master"), 0xdb9d5ccd871f255112c7da95ef746714a5125686b1ee9c0af00dedf94a788d3c
        );
        VM.assertEq(VM.parseJsonBytes(json, ".passwordNfcUtf8"), bytes(unicode" café friends "));
        VM.assertEq(sha256(hex"02"), VM.parseJsonBytes32(json, ".emptyLeaf"));
        SMR.Recovery memory req = _request(json);
        bytes32 scope = domain.scope(req.account, req.epoch, bytes16(VM.parseJsonBytes(json, ".salt")));
        bytes32[128] memory nodes = _policy(json, "", scope, VM.parseJsonBytes32(json, ".commitment"));
        uint256[] memory slots = VM.parseJsonUintArray(json, ".signersInOrder");
        for (uint256 i; i < slots.length; ++i) {
            bytes32[] memory path =
                VM.parseJsonBytes32Array(json, string.concat(".pathsLeafFirst[", VM.toString(i), "]"));
            VM.assertEq(path.length, 6);
            uint256 index = 64 + slots[i];
            for (uint256 level; level < path.length; ++level) {
                VM.assertEq(path[level], nodes[index ^ 1]);
                index >>= 1;
            }
        }
        _policy(json, ".nextPolicy", domain.scope(req.account, req.epoch + 1, req.nextSalt), req.nextCommitment);
    }

    function testSharedConsentSignerHashTagAndLimbs() public view {
        string memory json = _vector();
        SMR.Recovery memory req = _request(json);
        bytes32 digest = domain.digest(req);
        VM.assertEq(digest, VM.parseJsonBytes32(json, ".eip712.digest"));
        bytes32 separator = keccak256(
            abi.encode(
                keccak256(bytes(VM.parseJsonString(json, ".eip712.domainType"))),
                keccak256("Secret Multisig Recovery"),
                keccak256("1"),
                block.chainid,
                address(domain)
            )
        );
        bytes32 structHash =
            keccak256(abi.encode(keccak256(bytes(VM.parseJsonString(json, ".eip712.primaryType"))), req));
        VM.assertEq(separator, VM.parseJsonBytes32(json, ".eip712.domainSeparator"));
        VM.assertEq(structHash, VM.parseJsonBytes32(json, ".eip712.structHash"));
        VM.assertEq(keccak256(abi.encodePacked(hex"1901", separator, structHash)), digest);
        bytes32 signers = _signerHash(json);
        VM.assertEq(signers, VM.parseJsonBytes32(json, ".signersHash"));
        bytes32 scope = VM.parseJsonBytes32(json, ".scope");
        bytes32 tag = sha256(
            abi.encodePacked(
                hex"06", scope, VM.parseJsonBytes32(json, ".key"), VM.parseJsonBytes32(json, ".root"), digest, signers
            )
        );
        VM.assertEq(tag, VM.parseJsonBytes32(json, ".tag"));
        uint256[10] memory limbs =
            SMRHash.publicInputs(scope, VM.parseJsonBytes32(json, ".commitment"), digest, signers, tag);
        uint256[] memory expected = VM.parseJsonUintArray(json, ".publicInputsDecimal");
        VM.assertEq(limbs.length, expected.length);
        for (uint256 i; i < limbs.length; ++i) {
            VM.assertEq(limbs[i], expected[i]);
        }
    }

    function _signerHash(string memory json) private pure returns (bytes32) {
        SMR.Approval[] memory approvals = _approvals(json);
        uint256[] memory slots = VM.parseJsonUintArray(json, ".signersInOrder");
        Guardian[] memory roster = _guardians(json, "");
        Guardian[64] memory bySlot;
        for (uint256 i; i < roster.length; ++i) {
            bySlot[roster[i].slot] = roster[i];
        }
        VM.assertEq(approvals.length, slots.length);
        require(approvals.length > 0 && approvals.length <= 16);
        // forge-lint: disable-next-line(unsafe-typecast)
        bytes memory entries = abi.encodePacked(hex"05", uint8(approvals.length));
        for (uint256 i; i < approvals.length; ++i) {
            SMR.Approval memory a = approvals[i];
            Guardian memory g = bySlot[slots[i]];
            require(g.weight != 0, "signer slot absent from roster");
            VM.assertEq(a.signer, g.signer);
            VM.assertEq(a.kind, g.kind);
            entries = bytes.concat(entries, bytes1(a.kind), bytes20(a.signer));
        }
        return sha256(entries);
    }

    function testSharedReplacementDigestsAtNonceZero() public view {
        string memory json = _vector();
        SMR.Recovery memory req = _request(json);
        req.nonce = 0;
        bytes32 before = domain.digest(req);
        VM.assertEq(before, VM.parseJsonBytes32(json, ".replacementWithoutRecovery.oldApprovalDigest"));
        ++req.epoch;
        bytes32 afterReplacement = domain.digest(req);
        VM.assertEq(afterReplacement, VM.parseJsonBytes32(json, ".replacementWithoutRecovery.epochOnlyDigestControl"));
        VM.assertNotEq(before, afterReplacement);
    }

    function testSharedKitEnvelopeAndRecoveryCalldata() public view {
        string memory json = _vector();
        _checkKit(json);
        SMR.Recovery memory req = _request(json);
        VM.assertEq(
            abi.encodeCall(
                SMR.schedule,
                (req, _approvals(json), VM.parseJsonBytes32(json, ".tag"), VM.parseJsonBytes(json, ".proof"))
            ),
            VM.parseJsonBytes(json, ".calldata.schedule")
        );
        VM.assertEq(abi.encodeCall(SMR.finalize, (req)), VM.parseJsonBytes(json, ".calldata.finalize"));
    }

    function _checkKit(string memory json) private pure {
        VM.assertEq(
            VM.parseJsonBytes(json, ".kit.aad"),
            abi.encodePacked("SMR1", VM.parseJsonBytes32(json, ".scope"), VM.parseJsonBytes32(json, ".commitment"))
        );
        // Build the 64 fixed-width private slot records in their original order.
        bytes[64] memory records;
        Guardian[] memory roster = _guardians(json, "");
        for (uint256 i; i < roster.length; ++i) {
            records[roster[i].slot] = _record(roster[i]);
        }
        uint32 threshold = abi.decode(VM.parseJsonType(json, ".threshold", "uint32"), (uint32));
        bytes memory plaintext = abi.encodePacked(threshold);
        for (uint256 i; i < records.length; ++i) {
            plaintext = bytes.concat(plaintext, records[i].length == 0 ? new bytes(56) : records[i]);
        }
        bytes memory hints = VM.parseJsonBytes(json, ".kit.hintsUtf8");
        bytes memory padding = new bytes(VM.parseJsonUint(json, ".kit.paddingBytes"));
        // forge-lint: disable-next-line(unsafe-typecast)
        plaintext = bytes.concat(plaintext, abi.encodePacked(uint32(hints.length)), hints, padding);
        VM.assertEq(plaintext, VM.parseJsonBytes(json, ".kit.plaintext"));
        VM.assertEq(sha256(plaintext), VM.parseJsonBytes32(json, ".kit.plaintextSha256"));
        bytes memory envelope = VM.parseJsonBytes(json, ".kit.envelope");
        VM.assertEq(envelope.length, 4 + 12 + plaintext.length + 16);
        // The first four bytes are the fixed SMR1 file signature.
        // forge-lint: disable-next-line(unsafe-typecast)
        VM.assertEq(bytes4(envelope), hex"534d5231");
        bytes memory nonce = VM.parseJsonBytes(json, ".kit.nonce");
        bytes memory tag = VM.parseJsonBytes(json, ".kit.tag");
        VM.assertEq(nonce.length, 12);
        VM.assertEq(tag.length, 16);
        for (uint256 i; i < nonce.length; ++i) {
            VM.assertEq(envelope[4 + i], nonce[i]);
        }
        for (uint256 i; i < tag.length; ++i) {
            VM.assertEq(envelope[envelope.length - tag.length + i], tag[i]);
        }
        VM.assertEq(sha256(envelope), VM.parseJsonBytes32(json, ".kit.envelopeSha256"));
    }
}
