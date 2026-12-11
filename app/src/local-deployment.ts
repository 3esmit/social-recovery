// Composition root. The same manifest identifies the on-chain code and the local proof suite.
import { createPublicClient, http, isAddressEqual, type Address, type Hex, type WalletClient } from 'viem'
import { createSmrBackend } from './backends/smr'
import type { RecoveryBackend, RecoveryDeployment } from './backends/types'
import { authenticateManifest } from './core/smr/proverAssets'
import { exactFields, hexBytes, nonzeroAddress, positiveChainId } from './core/validation'
import { localTransport } from './wallet'

export const localRpc = 'http://127.0.0.1:8545'
export const localChainId = 31337

export interface DeploymentConnection {
  account: Address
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

export function parseDeployment(config: unknown, manifestBytes: Uint8Array, chainId: number, trustedManifestDigest?: Hex): RecoveryDeployment {
  const entry = exactFields(config, ['profile', 'chainId', 'account', 'module', 'owner', 'ensRegistry', 'ensResolver',
    'verifier', 'generatedVerifier', 'delay', 'manifestUrl', 'manifestDigest'])
  if (entry.profile !== 'smr-v1' || positiveChainId(entry.chainId) !== chainId ||
      entry.manifestUrl !== `/deployments/${chainId}.manifest.json`) {
    throw new Error('This deployment does not match the recovery profile. Check the configured network and restart the app.')
  }
  const manifestDigest = hexBytes(entry.manifestDigest, 'deployment manifest digest', 32)
  if ((!trustedManifestDigest && chainId !== localChainId) ||
      (trustedManifestDigest && trustedManifestDigest.toLowerCase() !== manifestDigest)) {
    throw new Error('The deployment does not match the pinned recovery manifest. Check the deployment configuration.')
  }
  const manifest = authenticateManifest(manifestBytes, manifestDigest)
  const { module, host, adapter, generatedVerifier } = manifest.deployment
  if (manifest.deployment.chainId !== chainId || !isAddressEqual(nonzeroAddress(entry.module, 'module'), module.address) ||
      !isAddressEqual(nonzeroAddress(entry.account, 'account'), host.address) || !isAddressEqual(nonzeroAddress(entry.verifier, 'verifier'), adapter.address) ||
      !isAddressEqual(nonzeroAddress(entry.generatedVerifier, 'generated verifier'), generatedVerifier.address)) {
    throw new Error('Recovery deployment addresses differ from the authenticated manifest. Check the deployment configuration.')
  }
  return {
    account: host.address, chainId, module: module.address, ens: nonzeroAddress(entry.ensRegistry, 'ENS registry'),
    adapter: adapter.address, generatedVerifier: generatedVerifier.address, manifestDigest,
    moduleCodeHash: module.runtimeCodeKeccak256, hostCodeHash: host.runtimeCodeKeccak256,
    adapterCodeHash: adapter.runtimeCodeKeccak256, generatedVerifierCodeHash: generatedVerifier.runtimeCodeKeccak256,
    verificationKeyId: manifest.verificationKey.moduleKeyId,
  }
}

async function deploymentFile(name: string, signal: AbortSignal) {
  const response = await fetch(`${import.meta.env.BASE_URL}deployments/${name}`, {
    signal, cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
  })
  if (!response.ok || response.headers.get('content-type')?.includes('text/html')) {
    throw new Error('Missing recovery deployment. Start the demo launcher or check the deployment files.')
  }
  return response
}

export async function loadLocalDeployment(signal: AbortSignal): Promise<DeploymentConnection> {
  const chainId = positiveChainId(Number(import.meta.env.VITE_RECOVERY_CHAIN_ID ?? localChainId))
  const network = configuredNetwork()
  const rpcUrl = import.meta.env.VITE_RECOVERY_RPC_URL || (chainId === localChainId ? localRpc : '')
  const url = new URL(rpcUrl)
  if (!['https:', 'http:'].includes(url.protocol)) throw new Error('Configure an HTTP or HTTPS recovery RPC.')
  const loopback = localTransport(rpcUrl, chainId)
  const pin = import.meta.env.VITE_SMR_MANIFEST_SHA256
  if (!loopback && !pin) throw new Error('Pin the deployment manifest digest before connecting to this recovery RPC.')
  const [configResponse, manifestResponse] = await Promise.all([
    deploymentFile(`${chainId}.json`, signal), deploymentFile(`${chainId}.manifest.json`, signal),
  ])
  const [config, manifestBytes] = await Promise.all([configResponse.json(), manifestResponse.arrayBuffer()])
  const deployment = parseDeployment(config, new Uint8Array(manifestBytes), chainId,
    pin ? hexBytes(pin, 'pinned manifest digest', 32) : undefined)
  if (import.meta.env.VITE_RECOVERY_CONTRACT &&
      !isAddressEqual(nonzeroAddress(import.meta.env.VITE_RECOVERY_CONTRACT, 'configured module'), deployment.module)) {
    throw new Error('The configured module differs from this deployment. Select the Secret Multisig Recovery module.')
  }

  const transport = loopback ?? http(rpcUrl, {
    retryCount: 0, timeout: 10000, fetchOptions: { redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer' },
  })
  const publicClient = createPublicClient({ transport })
  const backendFor = (walletClient?: WalletClient) => createSmrBackend({
    deployment, publicClient, walletClient, localRpcUrl: import.meta.env.DEV && loopback ? rpcUrl : undefined,
  })
  await backendFor().verifyDeployment(deployment, deployment.manifestDigest)
  return { ...network, account: deployment.account, rpcUrl, backendFor }
}
