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
  type Hex,
  type Transport,
} from 'viem'
import { foundry } from 'viem/chains'

function walletClient(address: Address, chain: Chain, transport: Transport) {
  return createWalletClient({ account: address, chain, transport })
}

export interface ConnectedWallet {
  client: ReturnType<typeof walletClient>
  /** Signs the already domain-separated ERC-2429 digest without a personal_sign prefix. */
  signRecoveryDigest?: (digest: Hex) => Promise<Hex>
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
  // personal_sign adds its own prefix and eth_sign is provider-dependent. Use onchain approve.
  return { client: walletClient(getAddress(address), chain, custom(provider, { retryCount: 0 })) }
}

export async function switchInjectedChain(provider: EIP1193Provider, chainId: number): Promise<void> {
  if (!Number.isSafeInteger(chainId) || chainId < 1) throw new Error('Invalid target chain.')
  await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: `0x${chainId.toString(16)}` }] })
}

function localTransport(rpcUrl: string, chainId: number | bigint) {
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
  const { demoAccounts } = await import('./anvil-accounts')
  return demoAccounts.map(({ address }, index) => ({ address, label: `Anvil #${index}` }))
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
  async function checkChain() {
    if (await client.getChainId() !== foundry.id) {
      throw new Error('The local RPC must report chain 31337 to use an Anvil demo account.')
    }
  }
  await checkChain()
  const { demoAccounts } = await import('./anvil-accounts')
  const signer = demoAccounts.find((account) => account.address === client.account.address)
  if (!signer) throw new Error('Choose one of the offered Anvil demo accounts.')
  return {
    // Anvil handles transactions for its unlocked demo accounts. Raw approval signing stays local.
    client,
    async signRecoveryDigest(digest) {
      if (!/^0x[0-9a-fA-F]{64}$/.test(digest)) throw new Error('Expected a 32-byte recovery digest.')
      await checkChain()
      return signer.sign({ hash: digest })
    },
  }
}
