import { getAddress, sha256, toBytes, type Address } from 'viem'
import { describe, expect, it, vi } from 'vitest'
import suite from '../../circuits/recovery/manifest.json'
import { loadLocalDeployment, parseDeployment } from './local-deployment'

const module = '0x1111111111111111111111111111111111111111'
const host = '0x2222222222222222222222222222222222222222'
const ens = '0x3333333333333333333333333333333333333333'
const moduleHash = sha256(toBytes('module'))
const hostHash = sha256(toBytes('host'))

function deployment(chainId = 31337) {
  const binding = {
    ...suite.deployment, chainId,
    module: { address: module, runtimeBytes: 200, runtimeCodeKeccak256: moduleHash },
    host: { address: host, runtimeBytes: 100, runtimeCodeKeccak256: hostHash },
  }
  const bytes = toBytes(JSON.stringify({ ...suite, deployment: binding }))
  const config = {
    profile: 'smr-v1', chainId, account: host, module, ensRegistry: ens, ensResolver: ens, owner: host, delay: 86400,
    verifier: binding.adapter.address, generatedVerifier: binding.generatedVerifier.address,
    manifestUrl: `/deployments/${chainId}.manifest.json`, manifestDigest: sha256(bytes),
  }
  return { bytes, config }
}

describe('successor deployment configuration', () => {
  it('reads the verifier identities bound to the saved manifest digest', () => {
    const { bytes, config } = deployment()
    expect(parseDeployment(config, bytes, 31337)).toMatchObject({
      account: host, module, ens, generatedVerifier: getAddress(config.generatedVerifier as Address),
      moduleCodeHash: moduleHash, hostCodeHash: hostHash, verificationKeyId: suite.verificationKey.moduleKeyId,
    })
  })

  it('rejects substituted manifest bytes, contract addresses and cross-network configuration', () => {
    const { bytes, config } = deployment()
    expect(() => parseDeployment(config, Uint8Array.from([...bytes, 32]), 31337)).toThrow(/manifest/)
    for (const field of ['module', 'account', 'verifier', 'generatedVerifier']) {
      expect(() => parseDeployment({ ...config, [field]: ens }, bytes, 31337)).toThrow(/addresses/)
    }
    expect(() => parseDeployment(config, bytes, 1)).toThrow()
    expect(() => parseDeployment({ ...config, profile: 'erc2429' }, bytes, 31337)).toThrow()
    expect(() => parseDeployment({ ...config, manifestUrl: 'https://different.example/test' }, bytes, 31337)).toThrow()
  })

  it('requires an independently configured manifest pin on an external network', () => {
    const { bytes, config } = deployment(1)
    expect(() => parseDeployment(config, bytes, 1)).toThrow(/pinned recovery manifest/)
    expect(() => parseDeployment(config, bytes, 1, hostHash)).toThrow(/pinned recovery manifest/)
    expect(parseDeployment(config, bytes, 1, config.manifestDigest).account).toBe(host)
  })

  it('requires a manifest pin before using a remote RPC even if it claims chain 31337', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    vi.stubEnv('VITE_RECOVERY_RPC_URL', 'https://demo.example')
    vi.stubEnv('VITE_SMR_MANIFEST_SHA256', '')
    try {
      await expect(loadLocalDeployment(new AbortController().signal)).rejects.toThrow(/Pin the deployment manifest/)
      expect(fetch).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
    }
  })
})
