import { useId, useRef, useState } from 'react'
import { Icon } from './Icon'
import { Badge } from './shared'

export function FileDrop({ label, accept, limit, limitLabel, testId, onFile, disabled }: {
  label: string; accept: string; limit: number; limitLabel: string; testId: string
  onFile(file: File | undefined): void; disabled: boolean
}) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File>()
  const [dragging, setDragging] = useState(false)
  const invalid = !!file && (file.size === 0 || file.size > limit)

  function select(next: File | undefined) {
    setDragging(false)
    setFile(next)
    onFile(next)
  }

  return <div className="file-field">
    <label htmlFor={id}>{label}</label>
    <div className="file-drop" data-state={dragging ? 'drag' : invalid ? 'error' : file ? 'loaded' : 'default'}
      onDragOver={event => {
        if (!event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        event.dataTransfer.dropEffect = disabled ? 'none' : 'copy'
        if (!disabled) setDragging(true)
      }}
      onDragLeave={event => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false)
      }}
      onDrop={event => {
        if (!event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        if (disabled || event.dataTransfer.files.length !== 1 || !input.current) {
          setDragging(false)
          return
        }
        input.current.files = event.dataTransfer.files
        select(input.current.files[0])
      }}>
      <Icon name={dragging ? 'upload' : invalid ? 'warning' : file ? 'success' : 'upload'} size={28}/>
      <div className="file-selection" aria-live="polite">
        <strong>{dragging ? 'Release to select file' : invalid ? (file.size > limit ? 'File too large' : 'File is empty') : file ? <bdi>{file.name}</bdi> : 'Drop your file here'}</strong>
        <span id={id + '-hint'}>{file && !invalid && !dragging ? <Badge tone="success" icon="check">Ready</Badge> :
          <>Maximum size {limitLabel}</>}</span>
      </div>
      <input id={id} ref={input} type="file" data-testid={testId} accept={accept} aria-invalid={invalid || undefined}
        aria-describedby={id + '-hint'} required onChange={event => select(event.currentTarget.files?.[0])}/>
      <span className="button-link secondary compact" aria-hidden="true">{file ? 'Replace file' : 'Choose file'}</span>
    </div>
  </div>
}
