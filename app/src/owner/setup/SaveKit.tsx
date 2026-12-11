import { useState } from 'react'
import type { RecoveryContext } from '../../backends/types'
import { kitFile } from '../../core/kit'
import { saveEncryptedKit } from '../../core/savedKit'

export function DownloadKit({ encrypted, onDownload }: { encrypted: string; onDownload: () => void }) {
  const [error, setError] = useState('')
  function download() {
    setError('')
    try {
      const file = kitFile(encrypted)
      const url = URL.createObjectURL(file)
      const link = document.createElement('a')
      link.href = url
      link.download = file.name
      document.body.append(link)
      try { link.click() } finally {
        link.remove()
        // Allow the browser to start the download before releasing the file URL.
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
      onDownload()
    } catch {
      setError('Your browser could not download the kit. Allow downloads for this page and try again.')
    }
  }

  return <>
    <button type="button" data-testid="kit-download" onClick={download}>Download encrypted kit</button>
    {error && <p role="alert" className="error">{error}</p>}
  </>
}

export function SaveKit({ encrypted, context, pending, downloaded, onDownload, onFinish }: {
  encrypted: string; context: RecoveryContext; pending: boolean; downloaded: boolean; onDownload: () => void; onFinish: () => void
}) {
  const [saved, setSaved] = useState(false)
  const [storeHere, setStoreHere] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  function finish() {
    if (!downloaded || !saved) return
    try {
      if (storeHere) saveEncryptedKit(context, encrypted)
      setDone(true)
      onFinish()
      setError('')
    } catch {
      setError('This browser could not keep another copy. Turn off the browser copy option and finish with your downloaded kit.')
    }
  }

  const status = '/owner/status?account=' + encodeURIComponent(context.account)
  if (done) return <div data-testid="setup-complete" role="status" className="notice">
    <h2>{pending ? 'Your change is waiting' : 'Your account is protected'}</h2>
    <p>{pending ? 'Keep your current kit until you activate the new protection. You’ll need the new kit afterwards.'
      : 'Keep your kit somewhere you can reach if you lose this device.'}</p>
    <a className="button-link" href={status}>View protection status</a>
  </div>

  return <div>
    <p>Your kit is an encrypted file containing your recovery friends and settings. You’ll need this file and your password if you lose your wallet.</p>
    {pending && <p>Your change is pending. Keep your previous kit until the new protection is active.</p>}
    <DownloadKit encrypted={encrypted} onDownload={onDownload} />
    <label className="check"><input type="checkbox" data-testid="kit-saved" disabled={!downloaded} checked={saved}
      onChange={e => setSaved(e.target.checked)} /> I saved it somewhere I can find after losing this device.</label>
    <label className="check"><input type="checkbox" data-testid="kit-remember" checked={storeHere}
      onChange={e => setStoreHere(e.target.checked)} /> Also keep an encrypted copy in this browser</label>
    <p>This optional copy can be opened with your password. Clearing browser data removes it. A new copy replaces any kit previously saved here for this account.</p>
    {error && <p role="alert" className="error">{error}</p>}
    <button type="button" data-testid="setup-finish" disabled={!saved || !downloaded} onClick={finish}>Finish setup</button>
  </div>
}
