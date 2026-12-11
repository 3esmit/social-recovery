// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createPublicClient, http, zeroHash } from 'viem'
import { createSmrBackend } from '../backends/smr'
import { loadLocalDeployment } from '../local-deployment'
import { AppSessionProvider } from '../session/AppSession'
import { listLocalDemoAccounts } from '../wallet'
import { AddressChip } from './shared'

vi.mock('../local-deployment', async original => ({
  ...await original<typeof import('../local-deployment')>(), loadLocalDeployment: vi.fn(),
}))
vi.mock('../wallet', async original => ({
  ...await original<typeof import('../wallet')>(), listLocalDemoAccounts: vi.fn(),
}))
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals() })

const friend = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
const account = '0x1111111111111111111111111111111111111111'
const module = '0x2222222222222222222222222222222222222222'

it('lets a local user inspect or copy the exact address behind each known demo identity', async () => {
  vi.mocked(listLocalDemoAccounts).mockResolvedValue([{address: friend, label: 'Anvil #1'}])
  const rpcUrl = 'http://127.0.0.1:8545'
  const deployment = {account, module, chainId: 31337, ens: friend, adapter: friend, generatedVerifier: friend,
    moduleCodeHash: zeroHash, hostCodeHash: zeroHash, adapterCodeHash: zeroHash, generatedVerifierCodeHash: zeroHash,
    verificationKeyId: zeroHash, manifestDigest: zeroHash} as const
  vi.mocked(loadLocalDeployment).mockResolvedValue({account, chainId: 31337, networkName: 'Local Anvil', rpcUrl,
    backendFor: () => createSmrBackend({deployment, publicClient: createPublicClient({transport: http(rpcUrl)}), localRpcUrl: rpcUrl})})
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', {clipboard: {writeText}})
  render(<AppSessionProvider><AddressChip address={friend}/><AddressChip address={account}/><AddressChip address={module}/></AppSessionProvider>)
  const button = await screen.findByRole('button', {name: 'Technical details for Anvil #1'})
  expect(screen.getByRole('button', {name: 'Technical details for Demo smart account'})).toBeDefined()
  expect(screen.getByRole('button', {name: 'Technical details for Recovery module'})).toBeDefined()
  const details = document.getElementById(button.getAttribute('aria-controls')!)!
  expect(details.hidden).toBe(true)
  fireEvent.click(button)
  expect(button.getAttribute('aria-expanded')).toBe('true')
  expect(details.hidden).toBe(false)
  expect(details.textContent).toContain(friend)
  fireEvent.click(screen.getByRole('button', {name: 'Copy address Anvil #1'}))
  expect(writeText).toHaveBeenCalledWith(friend)
})

it('keeps the abbreviated address and copy action outside a verified demo', () => {
  render(<AddressChip address={friend}/>)
  expect(screen.getByText('0x7099…79C8')).toBeDefined()
  expect(screen.getByRole('button', {name: 'Copy address 0x7099…79C8'})).toBeDefined()
})
