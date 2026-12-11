import { useEffect, useRef, useState } from 'react'
import { Icon } from '../ui/Icon'
import { AddressChip, Badge, shortAddress } from '../ui/shared'
import { useAppSession } from './AppSession'
import './connect.css'

const roles = ['Original owner', 'Friend one', 'Friend two', 'Friend three · carol.eth', 'New owner']
const names: Record<number, string> = { 1: 'Ethereum', 11155111: 'Sepolia', 31337: 'Local Anvil' }

export function ConnectPanel() {
  const session = useAppSession()
  const [expanded, setExpanded] = useState(false)
  const picker = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    if (!expanded) return
    function closeOutside(event: PointerEvent) {
      if (event.target instanceof Node && !picker.current?.contains(event.target)) setExpanded(false)
    }
    document.addEventListener('pointerdown', closeOutside)
    return () => document.removeEventListener('pointerdown', closeOutside)
  }, [expanded])
  const { walletAddress, walletChainId, networkName, chainId, pending, kind } = session
  const wrongChain = walletChainId !== null && walletChainId !== chainId
  const demo = kind === 'demo' ? session.demoAccounts.find(a => a.address === walletAddress) : undefined
  const currentNetwork = wrongChain ? names[walletChainId] ?? `Chain ${walletChainId}` : networkName
  const title = walletAddress ? demo?.label ?? 'Browser wallet' : 'Connect wallet'

  return <div className="connect-panel">
    <details className="wallet-picker" ref={picker} open={expanded}
      onToggle={event => setExpanded(event.currentTarget.open)}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          setExpanded(false)
          picker.current?.querySelector('summary')?.focus()
        }
      }}>
      <summary data-testid="wallet-menu" className={wrongChain ? 'wrong-network' : walletAddress ? 'wallet-is-connected' : undefined}>
        {walletAddress && !wrongChain ? <span className="connection-dot" aria-hidden="true"/> : <Icon name={wrongChain ? 'warning' : 'wallet'}/>}
        <span className="wallet-identity">
          <span>{title}</span>
          {walletAddress && <small className="connection-network">{wrongChain ? 'Wrong network · ' : ''}{currentNetwork}</small>}
        </span>
        {walletAddress && !demo && <code className="wallet-short-address">{shortAddress(walletAddress)}</code>}
        <Icon name="chevron" size={14}/>
      </summary>
      <div className="wallet-options">
        <div className="wallet-connected">
          <div className="wallet-line"><strong>{walletAddress ? 'Connected wallet' : 'Wallet connection'}</strong>
            {walletAddress && <Badge tone={wrongChain ? 'warning' : 'success'}>{wrongChain ? 'Wrong network' : 'Connected'}</Badge>}</div>
          {walletAddress && <AddressChip address={walletAddress}/>}
        </div>
        <div className="wallet-networks">
          <span className="caption">Network</span>
          <div className="wallet-line"><span className="icon-heading"><Icon name="link"/> {networkName}</span>
            {walletAddress && !wrongChain && <Icon name="check"/>}</div>
        </div>
        {import.meta.env.DEV && session.demoAccounts.length > 0 && <label className="wallet-demo">
          <span className="wallet-line">Demo wallet (local test chain only) <Badge>Demo only</Badge></span>
          <select data-testid="demo-wallet-select" disabled={pending} value={kind === 'demo' ? walletAddress ?? '' : ''}
            onChange={event => {
              const selected = session.demoAccounts.find(a => a.address === event.target.value)
              if (selected) void session.connectDemo(selected.address)
            }}>
            <option value="" disabled>Choose a demo wallet</option>
            {session.demoAccounts.map((account, index) =>
              <option key={account.address} value={account.address}>{account.label} · {roles[index]}</option>)}
          </select>
        </label>}
        <button type="button" data-testid="connect-injected" className="secondary" disabled={pending} aria-busy={pending || undefined}
          onClick={() => void session.connectBrowser()}>{kind === 'browser' ? 'Reconnect browser wallet' : 'Connect browser wallet'}</button>
        {walletAddress && <button type="button" className="text-button danger-text" data-testid="disconnect-wallet"
          onClick={session.disconnect}>Disconnect wallet</button>}
        {pending && <p role="status">Connecting to your wallet…</p>}
      </div>
    </details>
    {wrongChain && <div className="wallet-notice notice warning" role="alert">
      <p>Your wallet is on {currentNetwork}. Switch to {networkName} to continue.</p>
      <button type="button" data-testid="switch-network" className="secondary" disabled={pending}
        onClick={() => void session.switchNetwork()}>Switch to {networkName}</button>
    </div>}
    {session.walletError && <p className="wallet-notice" role="alert">{session.walletError}</p>}
    {session.deploymentError && <div className="wallet-notice" role="alert">
      <p>{session.deploymentError}</p>
      <button type="button" className="text-button" onClick={session.retryDeployment}>Retry connection</button>
    </div>}
  </div>
}
