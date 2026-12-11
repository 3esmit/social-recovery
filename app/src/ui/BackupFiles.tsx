import { useState } from 'react'
import { parseKit } from '../core/smr/kit'
import { Icon } from './Icon'
import { Badge, CopyButton } from './shared'

export type EncodedKit = { kitText: string; locatorText: string; epoch: bigint }

interface BackupFilesProps {
  kit: EncodedKit
  busy: boolean
  onContinue(): void
  actionLabel: string
  actionTestId: string
}

function downloadBackup(file: Blob, filename: string) {
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  try {
    link.href = url
    link.download = filename
    document.body.append(link)
    link.click()
  } finally {
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}

export function BackupFiles(props: BackupFilesProps) {
  // A different receipt identifies a different kit, even during the same epoch.
  return <ConfirmFiles key={props.kit.locatorText} {...props} />
}

function ConfirmFiles({ kit, busy, onContinue, actionLabel, actionTestId }: BackupFilesProps) {
  const [downloadedKit, setDownloadedKit] = useState(false)
  const [downloadedReceipt, setDownloadedReceipt] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  function download(format: 'smr' | 'receipt' | 'json') {
    try {
      if (format === 'smr') {
        const { envelope } = parseKit(kit.kitText)
        downloadBackup(new Blob([Uint8Array.from(envelope)], { type: 'application/octet-stream' }), `recovery-kit-epoch-${kit.epoch}.smr`)
        setDownloadedKit(true)
      } else {
        const receipt = format === 'receipt'
        const file = new Blob([receipt ? kit.locatorText : kit.kitText], { type: 'application/json' })
        downloadBackup(file, `recovery-${receipt ? 'receipt' : 'kit'}-epoch-${kit.epoch}.json`)
        if (receipt) setDownloadedReceipt(true)
      }
      setError('')
    } catch {
      setError('The download did not start. Allow downloads for this site and try again.')
    }
  }
  return <div className="flow-body backup-files">
    <h3 className="icon-heading"><Icon name="file" size={20}/> Save your recovery files</h3>
    <div className="backup-downloads">
      {([
        ['smr', 'kit-download', 'Download encrypted kit', `recovery-kit-epoch-${kit.epoch}.smr`, downloadedKit],
        ['receipt', 'locator-download', 'Download backup receipt', `recovery-receipt-epoch-${kit.epoch}.json`, downloadedReceipt],
      ] as const).map(([format, testId, label, filename, downloaded]) => <div className="backup-row" key={format}>
        <Icon name="download" size={20}/>
        <div><strong>{label}</strong><small>{filename}</small></div>
        {downloaded && <Badge tone="success" icon="check">Downloaded</Badge>}
        <button type="button" className="secondary compact" aria-label={label} disabled={busy} data-testid={testId} onClick={() => download(format)}>Download</button>
      </div>)}
    </div>
    <details className="disclosure"><summary>Get a text copy (optional)</summary>
      <div className="backup-text">
        <p>This JSON contains the encrypted kit and receipt. Keep your separate receipt for future checks.</p>
        <div className="actions">
          <CopyButton value={kit.kitText} disabled={busy} label="Copy encrypted kit text"/>
          <button type="button" className="secondary compact" disabled={busy} data-testid="kit-json-download" onClick={() => download('json')}>Download JSON copy</button>
        </div>
      </div>
    </details>
    <label className="check"><input type="checkbox" data-testid="kit-saved" checked={saved}
      disabled={!downloadedKit || !downloadedReceipt || busy} onChange={e => setSaved(e.target.checked)} /> I saved both files and can find them again.</label>
    {error && <p role="alert" className="error">{error}</p>}
    <button type="button" data-testid={actionTestId} disabled={!saved || !downloadedKit || !downloadedReceipt || busy} onClick={onContinue}>
      {actionLabel} <Icon name="arrow"/>
    </button>
  </div>
}
