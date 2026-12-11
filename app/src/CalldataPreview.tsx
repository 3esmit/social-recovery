import type { Address, Hex } from 'viem'
import { decodeRecoveryCalldata } from './core/calldata'
import { AddressChip } from './ui/shared'

export function CalldataPreview({ calldata, account }: { calldata: Hex; account?: Address }) {
  const call = decodeRecoveryCalldata(calldata)
  if (call.kind === 'unknown') {
    return <>
      <p className="error call-warning" role="alert"><strong>{call.warning}</strong> Ask your friend what this call does before you continue.</p>
      {call.details && <details>
        <summary>Technical details</summary>
        {account && <p>Recovery account <code>{account}</code></p>}
        <p>Unrecognized call data</p><code>{call.details.rawHex}</code>
      </details>}
    </>
  }
  return <>
    <p>If enough friends approve, control of this account moves to <AddressChip address={call.newOwner} />.</p>
    {call.kind === 'recoverAndSetup' &&
      <p>This call also sets new recovery protection. Future changes to it will have a delay of {call.setupDelay.toString()} seconds.</p>}
    <details>
      <summary>Technical details</summary>
      {account && <p>Recovery account <code>{account}</code></p>}
      <p>New owner <code>{call.newOwner}</code></p>
      {call.kind === 'recoverAndSetup' && <p>New protection commitment <code>{call.publicHash}</code></p>}
    </details>
  </>
}
