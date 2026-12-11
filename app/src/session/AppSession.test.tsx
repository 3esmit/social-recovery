// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { WalletClient } from 'viem'
import type { RecoveryBackend } from '../backends/types'
import { loadLocalDeployment } from '../local-deployment'
import { AppSessionProvider, useAppSession } from './AppSession'

vi.mock('../local-deployment', async importOriginal => ({
  ...await importOriginal<typeof import('../local-deployment')>(), loadLocalDeployment: vi.fn(),
}))
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks() })

const alice = '0x1111111111111111111111111111111111111111'
const bob = '0x2222222222222222222222222222222222222222'

async function start(switchAllowed = true) {
  let accounts = [alice]
  let chainId = '0x1'
  const listeners = new Map<string, () => void>()
  const provider = {
    request: vi.fn(async (call: { method: string; params?: [{ chainId: string }] }) => {
      if (call.method === 'eth_requestAccounts' || call.method === 'eth_accounts') return accounts
      if (call.method === 'eth_chainId') return chainId
      if (call.method === 'wallet_switchEthereumChain' && switchAllowed && call.params) {
        chainId = call.params[0].chainId
        listeners.get('chainChanged')?.()
        return null
      }
      throw new Error('Unsupported RPC method.')
    }),
    on: (event: string, fn: () => void) => listeners.set(event, fn),
    removeListener: (event: string) => listeners.delete(event),
  }
  const backendFor = vi.fn<(client?: WalletClient) => RecoveryBackend>(() => ({} as RecoveryBackend))
  vi.stubGlobal('ethereum', provider)
  vi.mocked(loadLocalDeployment).mockResolvedValue({
    chainId: 11155111, networkName: 'Sepolia', account: alice, rpcUrl: 'https://example.test', backendFor,
  })
  const { result } = renderHook(useAppSession, { wrapper: AppSessionProvider })
  await waitFor(() => expect(result.current.backend).toBeTruthy())
  await act(async () => { await result.current.connectBrowser() })
  return {
    result, provider, backendFor,
    setAccounts: (next: string[]) => { accounts = next; listeners.get('accountsChanged')?.() },
    setChain: (next: string) => { chainId = next; listeners.get('chainChanged')?.() },
  }
}

it('keeps wrong-chain connections read-only and binds a write backend after switching', async () => {
  const { result, provider, backendFor, setChain } = await start()
  expect(result.current.walletAddress).toBe(alice)
  expect(result.current.canWrite).toBe(false)
  expect(backendFor).toHaveBeenLastCalledWith(undefined)
  await act(async () => { await result.current.switchNetwork() })
  expect(provider.request).toHaveBeenCalledWith({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0xaa36a7' }] })
  await waitFor(() => expect(result.current.canWrite).toBe(true))
  expect(backendFor.mock.lastCall?.[0]?.account?.address).toBe(alice)
  act(() => setChain('0x1'))
  await waitFor(() => expect(result.current.walletChainId).toBe(1))
  expect(result.current.canWrite).toBe(false)
  expect(backendFor).toHaveBeenLastCalledWith(undefined)
})

it('tracks the active injected account without another permission prompt', async () => {
  const { result, provider, setAccounts } = await start()
  act(() => setAccounts([bob]))
  await waitFor(() => expect(result.current.walletAddress).toBe(bob))
  act(() => setAccounts([]))
  await waitFor(() => expect(result.current.pending).toBe(false))
  expect(result.current.walletAddress).toBeNull()
  expect(result.current.canWrite).toBe(false)
  expect(provider.request.mock.calls.filter(([call]) => call.method === 'eth_requestAccounts')).toHaveLength(1)
})

it('explains manual switching when the provider does not support it', async () => {
  const { result } = await start(false)
  await act(async () => { await result.current.switchNetwork() })
  expect(result.current.walletError).toMatch(/switch to Sepolia.*reconnect/)
  expect(result.current.walletAddress).toBe(alice)
  expect(result.current.canWrite).toBe(false)
})

it('keeps listening during a pending refresh and discards an older wallet reply', async () => {
  const { result, provider, setAccounts, setChain } = await start()
  let release!: (accounts: string[]) => void
  provider.request.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
  act(() => setAccounts([bob]))
  await waitFor(() => expect(result.current.pending).toBe(true))
  expect(result.current.canWrite).toBe(false)
  act(() => setChain('0xaa36a7'))
  await waitFor(() => expect(result.current.canWrite).toBe(true))
  expect(result.current.walletAddress).toBe(bob)
  await act(async () => { release([alice]) })
  expect(result.current.walletAddress).toBe(bob)
})
