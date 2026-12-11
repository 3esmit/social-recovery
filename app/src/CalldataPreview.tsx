import type { Hex } from 'viem'
import { decodeRecoveryCalldata } from './core/calldata'

export function CalldataPreview({ calldata }: { calldata: Hex }) {
  const call = decodeRecoveryCalldata(calldata)
  if (call.kind !== 'unknown') return <p>{call.summary}</p>

  return (
    <>
      <p role="alert"><strong>{call.warning}</strong></p>
      {call.details && (
        <details>
          <summary>Show raw calldata</summary>
          <code>{call.details.rawHex}</code>
        </details>
      )}
    </>
  )
}
