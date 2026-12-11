import { zeroAddress, type EIP1193Provider } from 'viem'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { connectInjectedWallet, connectLocalDemoWallet, getInjectedProvider, listLocalDemoAccounts } from './index'

const rpcUrl = 'http://127.0.0.1:8545'
const owner = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'
const consent = {
  domain: { name: 'Secret Multisig Recovery', version: '1', chainId: 31337, verifyingContract: owner },
  types: { Recovery: [{ name: 'epoch', type: 'uint64' }] },
  primaryType: 'Recovery', message: { epoch: 1n },
} as const

function mockChain(readChainId: () => string) {
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(input, init)
    expect(request.redirect).toBe('error')
    expect(request.credentials).toBe('omit')
    const { id, method } = await request.json()
    expect(method).toBe('eth_chainId')
    return Response.json({ jsonrpc: '2.0', id, result: readChainId() })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('local demo wallets', () => {
  it('offers the five public Anvil accounts only after verifying the live chain', async () => {
    let chainId = '0x1'
    const fetchMock = mockChain(() => chainId)
    expect(await listLocalDemoAccounts(rpcUrl, 31337)).toEqual([])
    chainId = '0x7a69'
    const offers = await listLocalDemoAccounts(rpcUrl, 31337n)
    expect(offers).toHaveLength(5)
    expect(offers[0]).toEqual({ address: owner, label: 'Anvil #0' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    await expect(connectLocalDemoWallet(rpcUrl, 31337, zeroAddress)).rejects.toThrow('offered')
  })

  it('rejects remote endpoints, credentials, proxy paths and other chains before any RPC call', async () => {
    const fetchMock = mockChain(() => '0x7a69')
    for (const url of [
      'https://example.org', 'http://localhost.example.org:8545', 'http://127.0.0.1@example.org',
      'http://user@localhost:8545', 'http://localhost/proxy', 'http://localhost?url=x',
      'http://localhost/#frag', 'ws://localhost:8545', '/relative',
    ]) {
      expect(await listLocalDemoAccounts(url, 31337)).toEqual([])
      await expect(connectLocalDemoWallet(url, 31337, owner)).rejects.toThrow('loopback')
    }
    expect(await listLocalDemoAccounts(rpcUrl, 1)).toEqual([])
    await expect(connectLocalDemoWallet(rpcUrl, 1, owner)).rejects.toThrow('31337')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('hides local accounts in production builds', async () => {
    vi.stubEnv('DEV', false)
    const fetchMock = mockChain(() => '0x7a69')
    expect(await listLocalDemoAccounts(rpcUrl, 31337)).toEqual([])
    await expect(connectLocalDemoWallet(rpcUrl, 31337, owner)).rejects.toThrow('development')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('asks the local Anvil wallet to sign EIP-712 consent', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const { id, method, params } = await new Request(input, init).json()
      if (method === 'eth_chainId') return Response.json({ jsonrpc: '2.0', id, result: '0x7a69' })
      expect(method).toBe('eth_signTypedData_v4')
      expect(params[0].toLowerCase()).toBe(owner.toLowerCase())
      expect(JSON.parse(params[1]).domain).toMatchObject({ name: 'Secret Multisig Recovery', chainId: 31337 })
      return Response.json({ jsonrpc: '2.0', id, result: '0xaa' })
    })
    vi.stubGlobal('fetch', fetchMock)
    const { client } = await connectLocalDemoWallet(rpcUrl, 31337, owner)
    expect(await client.signTypedData(consent)).toBe('0xaa')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})

describe('injected wallet', () => {
  it('discovers the provider without a prompt and requests access only on connect', async () => {
    const request = vi.fn(async ({ method }: { method: string }) => {
      if (method === 'eth_requestAccounts') return [owner]
      if (method === 'eth_chainId') return '0x7a69'
      if (method === 'eth_signTypedData_v4') return '0xaa'
      throw new Error('Unexpected method')
    })
    const provider = { request } as unknown as EIP1193Provider
    vi.stubGlobal('window', { ethereum: provider })
    expect(getInjectedProvider()).toBe(provider)
    expect(request).not.toHaveBeenCalled()
    const wallet = await connectInjectedWallet(provider)
    expect(wallet.client.account.address).toBe(owner)
    expect(wallet.client.chain.id).toBe(31337)
    expect(await wallet.client.signTypedData(consent)).toBe('0xaa')
    expect(request.mock.calls.map(([call]) => call.method)).toEqual(['eth_requestAccounts', 'eth_chainId', 'eth_signTypedData_v4'])
  })
})
