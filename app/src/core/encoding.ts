import {
  encodePacked, isAddress, keccak256, namehash, padHex, zeroHash,
  type Address, type Hex,
} from 'viem'
import { normalize } from 'viem/ens'

export function isBytes32(value: unknown): value is Hex {
  return typeof value === 'string' && /^0x[0-9a-fA-F]{64}$/.test(value)
}

function word(value: Hex): Hex {
  if (!isBytes32(value)) throw new Error('Expected a 32-byte hex value.')
  return value
}

function bytes(value: Hex): Hex {
  if (!/^0x(?:[0-9a-fA-F]{2})*$/.test(value)) throw new Error('Expected whole hex bytes.')
  return value
}

export function privateHash(userSecretData: Hex | Uint8Array): Hex {
  return keccak256(typeof userSecretData === 'string' ? bytes(userSecretData) : userSecretData)
}

export function executeHash(secretHash: Hex, recovery: Address, nonce: bigint): Hex {
  return keccak256(encodePacked(['bytes32', 'address', 'uint256'], [word(secretHash), recovery, nonce]))
}

export function partialReveal(executionHash: Hex): Hex {
  return keccak256(word(executionHash))
}

export function publicHash(reveal: Hex, root: Hex): Hex {
  return keccak256(encodePacked(['bytes32', 'bytes32'], [word(reveal), keccak256(word(root))]))
}

export function ensNamehash(name: string): Hex {
  return namehash(normalize(name))
}

/** The singleton distinguishes 20-byte wallet addresses from nonzero 32-byte ENS namehashes. */
export function leafHash(identifier: Hex): Hex {
  if (isAddress(identifier))
    return keccak256(encodePacked(['bytes1', 'bytes32'], ['0x00', padHex(identifier, { size: 32 })]))
  if (isBytes32(identifier) && identifier !== zeroHash)
    return keccak256(encodePacked(['bytes1', 'bytes32'], ['0x01', identifier]))
  throw new Error('Expected a guardian address or a nonzero ENS node.')
}

export function treeLeaf(guardianId: Hex, weight: bigint): Hex {
  return keccak256(encodePacked(['bytes32', 'uint256'], [word(guardianId), weight]))
}

export function approveHash(guardianId: Hex, reveal: Hex, calldest: Address, calldata: Hex): Hex {
  return keccak256(encodePacked(
    ['bytes32', 'bytes32', 'address', 'bytes'],
    [word(guardianId), word(reveal), calldest, bytes(calldata)],
  ))
}

/** Raw EIP-191 version 0 digest. Do not apply the personal_sign prefix. */
export function signingHash(recovery: Address, chainId: bigint, approval: Hex, ensNode: Hex): Hex {
  return keccak256(encodePacked(
    ['bytes2', 'address', 'uint256', 'bytes32', 'bytes32'],
    ['0x1900', recovery, chainId, word(approval), word(ensNode)],
  ))
}
