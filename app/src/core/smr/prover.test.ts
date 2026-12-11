import { afterEach, describe, expect, it, vi } from 'vitest'
import { sha256, zeroHash } from 'viem'
import suite from '../../../../circuits/recovery/manifest.json'
import { authenticateManifest, loadProverAssets } from './proverAssets'
import { proveRecovery, type WorkerReply } from './prover'
import type { RecoveryWitness } from './model'

const deployment = {
  chainId: 31337, adapter: suite.deployment.adapter, generatedVerifier: suite.deployment.generatedVerifier,
  module: { ...suite.deployment.module, runtimeBytes: 1, runtimeCodeKeccak256: zeroHash },
  host: { address: suite.deployment.module.address, runtimeBytes: 1, runtimeCodeKeccak256: zeroHash },
}
function encoded(value: unknown) { return new TextEncoder().encode(JSON.stringify(value)) }

describe('proof artifact authentication', () => {
  const manifest = { ...suite, deployment }
  const raw = encoded(manifest)
  it('reads runtime identities from bytes matching the enrollment receipt', () => {
    expect(authenticateManifest(raw, sha256(raw)).deployment).toEqual(deployment)
  })
  it('checks the receipt before fetching any proof material', async () => {
    const read = vi.fn(async () => raw)
    await expect(loadProverAssets(read, zeroHash)).rejects.toThrow('does not match')
    expect(read.mock.calls).toEqual([['manifest']])
  })
  it('rejects a different circuit suite even if the provided digest matches', () => {
    const changed = encoded({ ...manifest, provingKey: { sha256: '00'.repeat(32) } })
    expect(() => authenticateManifest(changed, sha256(changed))).toThrow('different proof suite')
  })
  it('rejects a manifest missing a bound host runtime', () => {
    const changed = encoded({ ...manifest, deployment: { ...deployment, host: { address: deployment.host.address } } })
    expect(() => authenticateManifest(changed, sha256(changed))).toThrow('invalid contract identity')
  })
  it('rejects truncated assets before invoking Noir or bb', async () => {
    await expect(loadProverAssets(async name => name === 'manifest' ? raw : new Uint8Array(1), sha256(raw)))
      .rejects.toThrow('incomplete')
  })
})

class TestWorker {
  static latest: TestWorker
  constructor() { TestWorker.latest = this }
  postMessage = vi.fn()
  terminate = vi.fn()
  onmessage?: (event: { data: WorkerReply }) => void
}
const input: RecoveryWitness = { limbs: [], key: [123], root: [], threshold: 1, count: 1, rows: [] }
afterEach(() => vi.unstubAllGlobals())

describe('local proof worker', () => {
  function start(signal?: AbortSignal) {
    vi.stubGlobal('Worker', TestWorker)
    vi.stubGlobal('crossOriginIsolated', true)
    const progress = vi.fn()
    const job = proveRecovery(input, zeroHash, progress, signal)
    return { job, progress, worker: TestWorker.latest }
  }
  it('terminates the private worker on success and reports progress', async () => {
    const { job, progress, worker } = start()
    expect(worker.postMessage).toHaveBeenCalledWith({ witness: input, manifestDigest: zeroHash, chainId: 31337 })
    worker.onmessage?.({ data: { progress: 'Preparing your recovery proof…' } })
    worker.onmessage?.({ data: { proof: '0xab' } })
    expect(progress).toHaveBeenCalledWith('Preparing your recovery proof…')
    expect(await job).toBe('0xab')
    expect(worker.terminate).toHaveBeenCalledOnce()
  })
  it('disposes the worker when the user closes recovery', async () => {
    const controller = new AbortController()
    const { job, worker } = start(controller.signal)
    controller.abort()
    await expect(job).rejects.toMatchObject({ name: 'AbortError' })
    expect(worker.terminate).toHaveBeenCalledOnce()
  })
  it('requires an isolated origin to start the prover', async () => {
    vi.stubGlobal('crossOriginIsolated', false)
    await expect(proveRecovery(input, zeroHash)).rejects.toThrow('cross-origin isolation')
  })
})
