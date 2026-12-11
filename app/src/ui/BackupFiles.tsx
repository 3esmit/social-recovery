import { useState } from 'react'
import { parseKit } from '../core/smr/kit'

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
  return <div className="flow-body">
    <button type="button" disabled={busy} data-testid="kit-download" onClick={() => download('smr')}>Download encrypted kit</button>
    <button type="button" disabled={busy} data-testid="locator-download" onClick={() => download('receipt')}>Download backup receipt</button>
    <details><summary>Get a text copy (optional)</summary>
      <p>This JSON file contains the encrypted kit and receipt. Keep your separate receipt for future checks.</p>
      <button type="button" className="secondary" disabled={busy} data-testid="kit-json-download" onClick={() => download('json')}>Download JSON copy</button>
    </details>
    <label className="check"><input type="checkbox" data-testid="kit-saved" checked={saved}
      disabled={!downloadedKit || !downloadedReceipt || busy} onChange={e => setSaved(e.target.checked)} /> I saved both files and can find them again.</label>
    {error && <p role="alert" className="error">{error}</p>}
    <button type="button" data-testid={actionTestId} disabled={!saved || !downloadedKit || !downloadedReceipt || busy} onClick={onContinue}>
      {actionLabel}
    </button>
  </div>
}
