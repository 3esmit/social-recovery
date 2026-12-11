// Composition root. Only deployment wiring chooses a concrete recovery backend.
import { createPublicClient, http, type Address, type WalletClient } from 'viem'
import { createErc2429Backend } from './backends/erc2429'
import type { RecoveryBackend } from './backends/types'
import { nonzeroAddress, positiveChainId } from './core/validation'

export const localRpc = 'http://127.0.0.1:8545'
export const localChainId = 31337

export interface DeploymentConnection {
  account: Address | null
  chainId: number
  networkName: string
  rpcUrl: string
  backendFor(walletClient?: WalletClient): RecoveryBackend
}

export function configuredNetwork() {
  const configured = Number(import.meta.env.VITE_RECOVERY_CHAIN_ID ?? localChainId)
  const chainId = Number.isSafeInteger(configured) && configured > 0 ? configured : localChainId
  const networkName = import.meta.env.VITE_RECOVERY_NETWORK_NAME || (chainId === localChainId ? 'Local Anvil' : `Chain ${chainId}`)
  return { chainId, networkName }
}

export async function loadLocalDeployment(signal: AbortSignal): Promise<DeploymentConnection> {
  positiveChainId(Number(import.meta.env.VITE_RECOVERY_CHAIN_ID ?? localChainId))
  const network = configuredNetwork()
  const configuredContract = import.meta.env.VITE_RECOVERY_CONTRACT
  let account: Address | null = null
  let recoveryContract: Address
  let rpcUrl: string
  if (configuredContract) {
    recoveryContract = nonzeroAddress(configuredContract, 'recovery contract')
    if (import.meta.env.VITE_RECOVERY_ACCOUNT) {
      account = nonzeroAddress(import.meta.env.VITE_RECOVERY_ACCOUNT, 'account')
    }
    rpcUrl = import.meta.env.VITE_RECOVERY_RPC_URL || (network.chainId === localChainId ? localRpc : '')
  } else {
    if (network.chainId !== localChainId) throw new Error('Missing recovery deployment configuration.')
    rpcUrl = localRpc
    const response = await fetch(`${import.meta.env.BASE_URL}deployments/31337.json`, { signal, cache: 'no-store' })
    if (!response.ok || response.headers.get('content-type')?.includes('text/html')) throw new Error('Missing local deployment.')
    const manifest: unknown = await response.json()
    if (!manifest || typeof manifest !== 'object' || !('chainId' in manifest) || manifest.chainId !== localChainId ||
        !('account' in manifest) || !('recoveryContract' in manifest)) throw new Error('Invalid local deployment.')
    account = nonzeroAddress(manifest.account, 'account')
    recoveryContract = nonzeroAddress(manifest.recoveryContract, 'recovery contract')
  }

  if (!/^https?:$/.test(new URL(rpcUrl).protocol)) throw new Error('Expected HTTP or HTTPS RPC URL.')
  const publicClient = createPublicClient({ transport: http(rpcUrl, { retryCount: 0, timeout: 5000 }) })
  if (await publicClient.getChainId() !== network.chainId) throw new Error('Recovery RPC chain mismatch.')
  return {
    ...network, account, rpcUrl,
    backendFor: walletClient => createErc2429Backend({
      deployment: { chainId: network.chainId, recoveryContract }, publicClient, walletClient,
    }),
  }
}
