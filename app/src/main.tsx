import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Address } from 'viem'
import {
  connectInjectedWallet, connectLocalDemoWallet, getInjectedProvider, listLocalDemoAccounts,
} from './wallet'
import type { RecoveryState } from './backends/types'
import './style.css'

type DemoAccounts = Awaited<ReturnType<typeof listLocalDemoAccounts>>

interface LocalAccount {
  account: Address
  state: RecoveryState
  demoAccounts: DemoAccounts
  rpc: string
  chainId: number
}

function App() {
  const [local, setLocal] = useState<LocalAccount>()
  const [deploymentError, setDeploymentError] = useState('')
  const [connected, setConnected] = useState<{ address: Address; injected: boolean }>()
  const [connecting, setConnecting] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!import.meta.env.DEV) return
    const controller = new AbortController()
    async function readDeployment() {
      const { loadLocalDeployment, localRpc } = await import('./local-deployment')
      const deployment = await loadLocalDeployment(controller.signal)
      if (!deployment || controller.signal.aborted) return
      const { account, backend } = deployment
      const { chainId } = backend.deployment
      const [state, demoAccounts] = await Promise.all([
        backend.readState(account), listLocalDemoAccounts(localRpc, chainId),
      ])
      if (!controller.signal.aborted) setLocal({ account, state, demoAccounts, rpc: localRpc, chainId })
    }
    void readDeployment().catch(() => {
      if (!controller.signal.aborted) setDeploymentError('Local deployment unavailable. Check that Anvil is running on chain 31337.')
    })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!connected?.injected) return
    const provider = getInjectedProvider()
    const clearConnection = () => setConnected(undefined)
    provider?.on?.('accountsChanged', clearConnection)
    provider?.on?.('chainChanged', clearConnection)
    provider?.on?.('disconnect', clearConnection)
    return () => {
      provider?.removeListener?.('accountsChanged', clearConnection)
      provider?.removeListener?.('chainChanged', clearConnection)
      provider?.removeListener?.('disconnect', clearConnection)
    }
  }, [connected])

  async function connect(demoAddress?: Address) {
    setConnecting(true)
    setError('')
    try {
      if (demoAddress && import.meta.env.DEV && local) {
        const { client } = await connectLocalDemoWallet(local.rpc, local.chainId, demoAddress)
        setConnected({ address: client.account.address, injected: false })
      } else {
        const provider = getInjectedProvider()
        if (!provider) throw new Error('Open this app in a browser with an Ethereum wallet.')
        const { client } = await connectInjectedWallet(provider)
        setConnected({ address: client.account.address, injected: true })
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Wallet connection failed.')
    } finally {
      setConnecting(false)
    }
  }

  return (
    <main>
      <header>
        <p className="protocol">ERC-2429</p>
        <h1>Smart account recovery</h1>
        <p>Connect a wallet to the recovery prototype.</p>
      </header>
      <section aria-labelledby="wallet">
        <h2 id="wallet">Wallet</h2>
        {connected ? (
          <>
            <p className="address" role="status">{connected.address}</p>
            <button onClick={() => setConnected(undefined)}>Disconnect from app</button>
          </>
        ) : (
          <>
            <button disabled={connecting} onClick={() => void connect()}>
              {connecting ? 'Connecting…' : 'Connect browser wallet'}
            </button>
            {import.meta.env.DEV && local && local.demoAccounts.length > 0 && (
              <fieldset>
                <legend>Local Anvil wallets · chain 31337</legend>
                {local.demoAccounts.map(({ address, label }) => (
                  <button key={address} type="button" disabled={connecting}
                    onClick={() => void connect(address)}>{label}</button>
                ))}
              </fieldset>
            )}
          </>
        )}
        {error && <p className="error" role="alert">{error}</p>}
      </section>
      {local && (
        <section aria-labelledby="local-account">
          <h2 id="local-account">Local demo account</h2>
          <p className="address">{local.account}</p>
          <dl>
            <dt>Recovery policy</dt><dd>{local.state.active ? 'Active' : 'Not configured'}</dd>
            <dt>Pending setup</dt><dd>{local.state.pending ? 'Requested' : 'None'}</dd>
            <dt>Recovery nonce</dt><dd>{local.state.nonce.toString()}</dd>
          </dl>
        </section>
      )}
      {deploymentError && <p className="error" role="status">{deploymentError}</p>}
      <footer>Unaudited prototype. Use a test account without real funds.</footer>
    </main>
  )
}

const root = document.getElementById('root')
if (!root) throw new Error('Missing app root.')
createRoot(root).render(<StrictMode><App /></StrictMode>)
