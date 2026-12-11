import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Address, EIP1193Provider } from 'viem'
import type { RecoveryBackend } from '../backends/types'
import { configuredNetwork, loadLocalDeployment, localChainId, type DeploymentConnection } from '../local-deployment'
import {
  connectInjectedWallet, connectLocalDemoWallet, getInjectedProvider, listLocalDemoAccounts, switchInjectedChain,
  type ConnectedWallet, type DemoAccount,
} from '../wallet'

type Connection = { wallet: ConnectedWallet; provider?: EIP1193Provider }
export interface AppSession {
  backend: RecoveryBackend | null
  account: Address | null
  walletAddress: Address | null
  walletChainId: number | null
  chainId: number
  networkName: string
  canWrite: boolean
  kind: 'demo' | 'browser' | null
  demoAccounts: readonly DemoAccount[]
  pending: boolean
  walletError: string
  deploymentError: string
  connectBrowser(): Promise<void>
  connectDemo(address: Address): Promise<void>
  disconnect(): void
  switchNetwork(): Promise<void>
  retryDeployment(): void
}

const Context = createContext<AppSession | null>(null)

export function useAppSession(): AppSession {
  const value = useContext(Context)
  if (!value) throw new Error('Wallet session is unavailable. Reload the page and try again.')
  return value
}

/** These names come from the local deployment and Anvil, independently of the invitation or kit. */
export function useDemoAddressName(address: string): string | undefined {
  const session = useContext(Context)
  if (!session?.backend?.canAdvanceLocalTime || !session.demoAccounts.length || session.chainId !== localChainId ||
      (session.walletChainId !== null && session.walletChainId !== localChainId)) return
  const value = address.toLowerCase()
  if (value === session.account?.toLowerCase()) return 'Demo smart account'
  if (value === session.backend.deployment.module.toLowerCase()) return 'Recovery module'
  return session.demoAccounts.find(wallet => wallet.address.toLowerCase() === value)?.label
}

export function AppSessionProvider({ children }: { children: ReactNode }) {
  const [deployment, setDeployment] = useState<DeploymentConnection>()
  const [deploymentError, setDeploymentError] = useState('')
  const [reload, setReload] = useState(0)
  const [demoAccounts, setDemoAccounts] = useState<readonly DemoAccount[]>([])
  const [connection, setConnection] = useState<Connection>()
  const [pending, setPending] = useState(false)
  const [walletError, setWalletError] = useState('')
  const generation = useRef(0)

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      const deployed = await loadLocalDeployment(controller.signal)
      if (controller.signal.aborted) return
      setDeployment(deployed)
      if (import.meta.env.DEV && deployed.chainId === localChainId) {
        const accounts = await listLocalDemoAccounts(deployed.rpcUrl, deployed.chainId)
        if (!controller.signal.aborted) setDemoAccounts(accounts)
      }
    }
    void load().catch(() => {
      if (!controller.signal.aborted) setDeploymentError(configuredNetwork().chainId !== localChainId
        ? 'The recovery network is unavailable. Check the configured deployment and RPC, then retry.'
        : 'The local demo is unavailable. Start the demo launcher, then retry the connection.')
    })
    return () => controller.abort()
  }, [reload])

  const disconnect = useCallback(() => {
    generation.current++
    setConnection(undefined)
    setPending(false)
    setWalletError('')
  }, [])

  // Discard late browser permission replies and stale chain/account refreshes after a newer selection.
  const connect = useCallback(async (next: () => Promise<Connection>, failure: string, refresh = false) => {
    const ticket = ++generation.current
    // Keep provider listeners live until an account or network refresh settles.
    if (!refresh) setConnection(undefined)
    setPending(true)
    setWalletError('')
    try {
      const result = await next()
      if (ticket === generation.current) setConnection(result)
    } catch {
      if (ticket === generation.current) {
        setConnection(undefined)
        setWalletError(failure)
      }
    } finally {
      if (ticket === generation.current) setPending(false)
    }
  }, [])

  const provider = connection?.provider
  useEffect(() => {
    if (!provider) return
    const refresh = () => { void connect(async () => ({ wallet: await connectInjectedWallet(provider, false), provider }),
      'Your wallet connection changed. Connect the wallet again to continue.', true) }
    provider.on?.('accountsChanged', refresh)
    provider.on?.('chainChanged', refresh)
    provider.on?.('disconnect', disconnect)
    return () => {
      provider.removeListener?.('accountsChanged', refresh)
      provider.removeListener?.('chainChanged', refresh)
      provider.removeListener?.('disconnect', disconnect)
    }
  }, [provider, connect, disconnect])

  const network = deployment ?? configuredNetwork()
  const wallet = connection?.wallet
  const walletChainId = wallet?.client.chain.id ?? null
  const matched = !!wallet && walletChainId === network.chainId
  const canWrite = Boolean(deployment && matched && !pending)
  const writeClient = canWrite ? wallet?.client : undefined
  const backend = useMemo(() => deployment?.backendFor(writeClient) ?? null, [deployment, writeClient])

  async function connectBrowser() {
    const injected = getInjectedProvider()
    if (!injected) {
      setWalletError(demoAccounts.length
        ? 'No browser wallet was found. Open this page in your wallet browser or choose a local demo wallet.'
        : 'No browser wallet was found. Open this page in a browser with an Ethereum wallet and reconnect.')
      return
    }
    await connect(async () => ({ wallet: await connectInjectedWallet(injected), provider: injected }),
      'Your wallet did not connect. Unlock it and approve the connection request, then try again.')
  }

  async function connectDemo(address: Address) {
    if (!import.meta.env.DEV || !deployment || !demoAccounts.some(a => a.address === address)) return
    await connect(async () => ({ wallet: await connectLocalDemoWallet(deployment.rpcUrl, deployment.chainId, address) }),
      'The demo wallet could not connect. Check that the local test chain is running and try again.')
  }

  async function switchNetwork() {
    if (!provider) return
    // Keep the wallet visible on rejection so manual switching and another attempt are available.
    const ticket = ++generation.current
    setPending(true)
    setWalletError('')
    try {
      await switchInjectedChain(provider, network.chainId)
      const next = await connectInjectedWallet(provider, false)
      if (generation.current === ticket) setConnection({ wallet: next, provider })
    } catch {
      if (generation.current === ticket) setWalletError(`Open your wallet and switch to ${network.networkName} (chain ${network.chainId}), then reconnect.`)
    } finally {
      if (generation.current === ticket) setPending(false)
    }
  }

  function retryDeployment() {
    setDeploymentError('')
    setDeployment(undefined)
    setDemoAccounts([])
    setReload(n => n + 1)
  }

  return <Context.Provider value={{
    backend, account: deployment?.account ?? null, walletAddress: wallet?.client.account.address ?? null,
    walletChainId, chainId: network.chainId, networkName: network.networkName, canWrite,
    kind: wallet ? (provider ? 'browser' : 'demo') : null,
    demoAccounts, pending, deploymentError, walletError, connectBrowser, connectDemo, disconnect, switchNetwork, retryDeployment,
  }}>{children}</Context.Provider>
}
