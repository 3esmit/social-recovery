import {
  createPublicClient,
  createWalletClient,
  custom,
  defineChain,
  getAddress,
  http,
  type Address,
  type Chain,
  type EIP1193Provider,
  type Transport,
} from 'viem'
import { foundry } from 'viem/chains'

function walletClient(address: Address, chain: Chain, transport: Transport) {
  return createWalletClient({ account: address, chain, transport })
}

export interface ConnectedWallet {
  client: ReturnType<typeof walletClient>
}

export interface DemoAccount {
  address: Address
  label: string
}

export function getInjectedProvider(): EIP1193Provider | undefined {
  if (typeof window === 'undefined') return undefined
  const provider = (window as Window & { ethereum?: EIP1193Provider }).ethereum
  return typeof provider?.request === 'function' ? provider : undefined
}

export async function connectInjectedWallet(provider: EIP1193Provider, prompt = true): Promise<ConnectedWallet> {
  const [address] = await provider.request({ method: prompt ? 'eth_requestAccounts' : 'eth_accounts' })
  if (!address) throw new Error('The wallet did not share an account.')
  const id = Number(await provider.request({ method: 'eth_chainId' }))
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('The wallet reported an invalid chain ID.')
  const chain = defineChain({
    id,
    name: `Chain ${id}`,
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [] } }, // The injected provider supplies the transport.
  })
  return { client: walletClient(getAddress(address), chain, custom(provider, { retryCount: 0 })) }
}

export async function switchInjectedChain(provider: EIP1193Provider, chainId: number): Promise<void> {
  if (!Number.isSafeInteger(chainId) || chainId < 1) throw new Error('Invalid target chain.')
  await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: `0x${chainId.toString(16)}` }] })
}

export function localTransport(rpcUrl: string, chainId: number | bigint) {
  if (chainId !== foundry.id && chainId !== BigInt(foundry.id)) return undefined
  let url: URL
  try {
    url = new URL(rpcUrl)
  } catch {
    return undefined
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.username || url.password || url.pathname !== '/' || url.search || url.hash
  ) return undefined
  return http(url.origin, {
    fetchOptions: { redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer' },
    retryCount: 0,
    timeout: 3000,
  })
}

// Public addresses from Anvil's default deterministic deployment. The browser needs no keys.
const localDemoAddresses: readonly Address[] = [
  '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266', '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
  '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC', '0x90F79bf6EB2c4f870365E785982E1f101E93b906',
  '0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65',
]

export async function listLocalDemoAccounts(
  rpcUrl: string,
  configuredChainId: number | bigint,
): Promise<readonly DemoAccount[]> {
  if (!import.meta.env.DEV) return []
  const transport = localTransport(rpcUrl, configuredChainId)
  if (!transport) return []
  const client = createPublicClient({ transport })
  try {
    if (await client.getChainId() !== foundry.id) return []
  } catch {
    return []
  }
  return localDemoAddresses.map((address, index) => ({ address, label: `Anvil #${index}` }))
}

export async function connectLocalDemoWallet(
  rpcUrl: string,
  configuredChainId: number | bigint,
  address: Address,
): Promise<ConnectedWallet> {
  if (!import.meta.env.DEV) throw new Error('The local demo wallet requires a development build.')
  const transport = localTransport(rpcUrl, configuredChainId)
  if (!transport) throw new Error('The local demo wallet requires a loopback RPC and chain 31337.')
  const client = walletClient(getAddress(address), foundry, transport)
  if (await client.getChainId() !== foundry.id) {
    throw new Error('The local RPC must report chain 31337 to use an Anvil demo account.')
  }
  if (!localDemoAddresses.includes(client.account.address)) throw new Error('Choose one of the offered Anvil demo accounts.')
  // Anvil signs typed data and transactions for the selected unlocked account.
  return { client }
}
