import { useId, useState } from 'react'
import { useDemoAddressName } from '../session/AppSession'

export function shortAddress(address: string) {
  return address.slice(0, 6) + '…' + address.slice(-4)
}

export function CopyButton({ value, label, testId, compact = false }: {
  value: string; label: string; testId?: string; compact?: boolean
}) {
  const [result, setResult] = useState<{ value: string; copied: boolean }>()
  const copied = result?.value === value && result.copied
  const failed = result?.value === value && !result.copied
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setResult({ value, copied: true })
    } catch {
      setResult({ value, copied: false })
    }
  }
  return <span className="copy-control">
    <button type="button" className={'copy-button' + (compact ? ' compact' : '')}
      data-testid={testId} aria-label={label} title={label} onClick={() => void copy()}>
      <svg aria-hidden="true" width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6">
        {copied ? <path d="m3 10 4 4 10-10"/> : <><rect x="7" y="7" width="10" height="11" rx="2"/><path d="M12 5V3H3v10h2"/></>}
      </svg>{!compact && <span>{copied ? 'Copied' : label}</span>}
    </button>
    <span className="sr-only" role="status">{copied ? 'Copied to clipboard.' : ''}</span>
    {failed && <span className="copy-fallback"><span role="alert">Clipboard access is unavailable. Select the value below to copy it.</span>
      <details><summary>Copy manually</summary><textarea readOnly aria-label={label} value={value} onFocus={e => e.currentTarget.select()}/></details></span>}
  </span>
}

export function AddressChip({ address }: { address: string }) {
  const name = useDemoAddressName(address)
  const [expanded, setExpanded] = useState(false)
  const id = useId()
  return <span className="address-chip">
    {name ? <button type="button" className="address-label" aria-label={'Technical details for ' + name}
      aria-controls={id} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {name}<span aria-hidden="true">{expanded ? '▴' : '▾'}</span>
    </button> : <span>{shortAddress(address)}</span>}
    <CopyButton compact label={'Copy address ' + (name ?? shortAddress(address))} value={address}/>
    {name && <span id={id} className="address-details" hidden={!expanded}>Technical details <code>{address}</code></span>}
  </span>
}

export function Stepper({ steps, current }: { steps: readonly string[]; current: number }) {
  return <ol className="stepper" aria-label="Steps">
    {steps.map((step, index) => <li key={step} aria-current={current === index ? 'step' : undefined}
      className={index < current ? 'complete' : index === current ? 'current' : ''}>
      <span className="step-number" aria-hidden="true">{index < current ? '✓' : index + 1}</span>
      <span>{step}</span>
    </li>)}
  </ol>
}
