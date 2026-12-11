import { createPublicClient, getAddress, http, isAddress, zeroAddress, type Address } from 'viem'
import { foundry } from 'viem/chains'
import { createErc2429Backend } from './backends/erc2429'
import type { RecoveryBackend } from './backends/types'

export const localRpc = 'http://127.0.0.1:8545'
export const localChainId = foundry.id

interface LocalDeployment {
  account: Address
  backend: RecoveryBackend
}

function deploymentAddress(value: unknown, field: string): Address {
  if (typeof value !== 'string' || !isAddress(value) || value === zeroAddress) {
    throw new Error(`Invalid ${field} address in the local deployment.`)
  }
  return getAddress(value)
}

export async function loadLocalDeployment(signal: AbortSignal): Promise<LocalDeployment | undefined> {
  const response = await fetch(`${import.meta.env.BASE_URL}deployments/31337.json`, { signal })
  // Vite can serve its HTML fallback when the optional Anvil deployment file is absent.
  if (response.status === 404 || response.headers.get('content-type')?.includes('text/html')) return
  if (!response.ok) throw new Error('Cannot read the local deployment file.')
  const manifest: unknown = await response.json()
  if (!manifest || typeof manifest !== 'object' ||
      !('chainId' in manifest) || manifest.chainId !== localChainId ||
      !('account' in manifest) || !('recoveryContract' in manifest)) {
    throw new Error('Expected a local deployment for chain 31337.')
  }

  const account = deploymentAddress(manifest.account, 'account')
  const recoveryContract = deploymentAddress(manifest.recoveryContract, 'recovery contract')
  const publicClient = createPublicClient({
    chain: foundry, transport: http(localRpc, { retryCount: 0, timeout: 3000 }),
  })
  return {
    account,
    backend: createErc2429Backend({ deployment: { chainId: localChainId, recoveryContract }, publicClient }),
  }
}
