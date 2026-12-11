import type { Hex } from 'viem'
import type { RecoveryWitness } from './model'

export class LocalProofError extends Error {}

export type ProofJob = { witness: RecoveryWitness; manifestDigest: Hex; chainId: number }
export type WorkerReply = { progress: string } | { proof: Hex } | { failed: true }

export function proveRecovery(
  witness: RecoveryWitness, manifestDigest: Hex, onProgress?: (message: string) => void,
  signal?: AbortSignal, chainId = 31337,
): Promise<Hex> {
  if (!Number.isSafeInteger(chainId) || chainId < 1 || !/^0x[0-9a-f]{64}$/i.test(manifestDigest)) {
    return Promise.reject(new LocalProofError('Check your network and open the receipt saved at enrollment.'))
  }
  if (!globalThis.crossOriginIsolated || typeof Worker === 'undefined') {
    return Promise.reject(new LocalProofError('Local proving needs a browser with cross-origin isolation. Open the app on its dedicated secure origin.'))
  }
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./prover.worker.ts', import.meta.url), { type: 'module' })
    function cleanup() {
      worker.terminate()
      signal?.removeEventListener('abort', abort)
    }
    function abort() {
      cleanup()
      reject(new DOMException('Recovery proof cancelled.', 'AbortError'))
    }
    function fail() {
      cleanup()
      reject(new LocalProofError('The local proof could not be prepared. Check your saved kit and try a desktop browser with enough free memory.'))
    }
    signal?.addEventListener('abort', abort, { once: true })
    worker.onerror = event => { event.preventDefault(); fail() }
    worker.onmessageerror = fail
    worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
      if ('progress' in data) onProgress?.(data.progress)
      else if ('proof' in data) { cleanup(); resolve(data.proof) }
      else fail()
    }
    try { worker.postMessage({ witness, manifestDigest, chainId } satisfies ProofJob) }
    catch { fail() }
  })
}
