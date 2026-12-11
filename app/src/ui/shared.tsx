import { useId, useState, type ReactNode } from 'react'
import { useDemoAddressName } from '../session/AppSession'
import { Icon, type IconName } from './Icon'
import { duration } from './time'

export function shortAddress(address: string) {
  return address.slice(0, 6) + '…' + address.slice(-4)
}

export function CopyButton({ value, label, testId, compact = false, primary = false, disabled = false }: {
  value: string; label: string; testId?: string; compact?: boolean; primary?: boolean; disabled?: boolean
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
  return <span className={compact ? 'copy-control compact-copy' : 'copy-control'}>
    <button type="button" className={'copy-button' + (compact ? ' icon-button' : primary ? '' : ' secondary')}
      data-copied={copied || undefined} disabled={disabled} data-testid={testId} aria-label={label} title={label} onClick={() => void copy()}>
      <Icon name={copied ? 'check' : 'copy'} size={14}/>{!compact && <span>{copied ? 'Copied' : label}</span>}
    </button>
    <span className="sr-only" role="status">{copied ? 'Copied to clipboard.' : ''}</span>
    {failed && <span className="copy-fallback">
      <span className="notice warning" role="alert">Clipboard access is unavailable. Select the value below to copy it.</span>
      <textarea readOnly aria-label={label} value={value} onFocus={e => e.currentTarget.select()}/>
    </span>}
  </span>
}

export function ShareLink({ value, label, testId, children }: {
  value: string; label: string; testId?: string; children: ReactNode
}) {
  const url = new URL(value)
  return <div className="share-link">
    <div className="share-link-row">
      <code title="Recovery link preview"><Icon name="link"/>{url.origin}{url.pathname}<span aria-hidden="true">{url.search || url.hash ? '…' : ''}</span></code>
      <CopyButton value={value} label={label} testId={testId} primary/>
    </div>
    <p>{children}</p>
  </div>
}

export function AddressChip({ address }: { address: string }) {
  const name = useDemoAddressName(address)
  const [expanded, setExpanded] = useState(false)
  const id = useId()
  return <span className="address-chip">
    {name ? <button type="button" className="address-label text-button" aria-label={'Technical details for ' + name}
      aria-controls={id} aria-expanded={expanded} onClick={() => setExpanded(!expanded)} onKeyDown={event => {
        if (event.key === 'Escape') setExpanded(false)
      }}>
      <span className="identity-dot" aria-hidden="true"/>{name}<Icon name="chevron" size={12}/>
    </button> : <span className="address-value"><Icon name="key" size={12}/>{shortAddress(address)}</span>}
    <CopyButton compact label={'Copy address ' + (name ?? shortAddress(address))} value={address}/>
    {name && <span id={id} className="address-details" hidden={!expanded}><strong>Technical details</strong>
      <span>Full address</span><code>{address}</code>
    </span>}
  </span>
}

export function Stepper({ steps, current }: { steps: readonly string[]; current: number }) {
  return <div className="stepper">
    <p className="stepper-mobile" aria-hidden="true">{current >= steps.length ? 'All steps complete' : `Step ${current + 1} of ${steps.length} · ${steps[current]}`}</p>
    <ol aria-label="Steps">
      {steps.map((step, index) => <li key={step} aria-current={current === index ? 'step' : undefined}
        className={index < current ? 'complete' : index === current ? 'current' : ''}>
        <span className="step-number" aria-hidden="true">{index < current ? <Icon name="check" size={14}/> : index + 1}</span>
        <span className="step-rail" aria-hidden="true"/>
        <span className="step-label">{step}<small>{index < current ? 'Completed' : index === current ? 'Current' : 'Upcoming'}</small></span>
      </li>)}
    </ol>
  </div>
}

type Tone = 'neutral' | 'success' | 'warning' | 'info' | 'sage'

export function Badge({ tone = 'neutral', icon, children }: { tone?: Tone; icon?: IconName; children: ReactNode }) {
  return <span className={`badge ${tone}`}>{icon && <Icon name={icon} size={12}/>} {children}</span>
}

export function DemoDelay({ disabled, onAdvance, testId }: { disabled: boolean; onAdvance(): void; testId?: string }) {
  return <div className="demo-delay warning">
    <div><Badge tone="warning">Demo only</Badge><p>Advance the clock on the local test chain.</p></div>
    <button type="button" className="secondary" data-testid={testId} disabled={disabled} onClick={onAdvance}>
      <Icon name="skip"/> Skip waiting period (local demo only)
    </button>
  </div>
}

export function Countdown({ seconds, delay, expired = false, testId }: {
  seconds: number; delay: number; expired?: boolean; testId?: string
}) {
  const ready = seconds <= 0 && !expired
  const finalMinutes = !ready && !expired && seconds <= 15 * 60 && delay > 15 * 60
  return <div className="countdown" data-tone={ready ? 'success' : expired || finalMinutes ? 'warning' : 'sage'}>
    <Badge tone={ready ? 'success' : expired || finalMinutes ? 'warning' : 'sage'} icon={ready ? 'check' : 'clock'}>
      {ready ? 'Waiting period complete' : expired ? 'Window closed' : finalMinutes ? 'Final minutes' : 'Waiting period active'}
    </Badge>
    <p className="countdown-readout">{ready ? 'Ready to finalize' : expired ? 'Recovery expired' :
      <>Ready in <span role="timer" data-testid={testId}>{duration(seconds)}</span></>}</p>
    {!expired && delay > 0 && <progress max={delay} value={Math.max(0, Math.min(delay, delay - seconds))} aria-label="Waiting period elapsed"/>}
  </div>
}
