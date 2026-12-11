import { decodeFunctionData, encodeFunctionData, parseAbi, type Address, type Hex } from 'viem'

export const recoveryCallsAbi = parseAbi([
  'function recover(address newOwner)',
  'function recoverAndSetup(address newOwner, bytes32 publicHash, uint256 setupDelay)',
])

export function encodeRecoverCalldata(newOwner: Address): Hex {
  return encodeFunctionData({ abi: recoveryCallsAbi, functionName: 'recover', args: [newOwner] })
}

export type RecoveryCall =
  | { kind: 'recover'; newOwner: Address; summary: string }
  | { kind: 'recoverAndSetup'; newOwner: Address; publicHash: Hex; setupDelay: bigint; summary: string }
  | { kind: 'unknown'; warning: string; details: { rawHex: Hex } | null }

function unknownCall(rawHex: Hex | null): RecoveryCall {
  return {
    kind: 'unknown',
    warning: 'Warning — unrecognized account call. Approving it could authorize arbitrary account actions.',
    // Render details only inside the raw-calldata disclosure.
    details: rawHex === null ? null : { rawHex },
  }
}

export function decodeRecoveryCalldata(calldata: Hex): RecoveryCall {
  if (!/^0x(?:[a-fA-F0-9]{2})*$/.test(calldata)) return unknownCall(null)

  try {
    const call = decodeFunctionData({ abi: recoveryCallsAbi, data: calldata })
    // A permissive ABI decoder can discard trailing data or nonzero address padding.
    const canonical = encodeFunctionData({ abi: recoveryCallsAbi, ...call })
    if (canonical.toLowerCase() !== calldata.toLowerCase()) return unknownCall(calldata)

    const [newOwner] = call.args
    if (call.functionName === 'recover') {
      return { kind: 'recover', newOwner, summary: `Change the account owner to ${newOwner}.` }
    }
    const [, publicHash, setupDelay] = call.args
    return {
      kind: 'recoverAndSetup',
      newOwner,
      publicHash,
      setupDelay,
      summary: `Change the account owner to ${newOwner} and set recovery commitment ${publicHash}. Future changes to this setup have a delay of ${setupDelay} seconds.`,
    }
  } catch {
    return unknownCall(calldata)
  }
}
