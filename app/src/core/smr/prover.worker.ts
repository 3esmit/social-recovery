import { proveWithAssets, type ProverAsset } from './proverEngine'
import type { ProofJob, WorkerReply } from './prover'

const send = (reply: WorkerReply) => self.postMessage(reply)

self.onmessage = async ({ data }: MessageEvent<ProofJob>) => {
  try {
    const files: Record<ProverAsset, string> = {
      manifest: `deployments/${data.chainId}.manifest.json`,
      artifact: 'smr-prover/recovery.json', vk: 'smr-prover/vk',
      g1: 'smr-prover/g1.dat', g2: 'smr-prover/g2.dat',
    }
    const read = async (name: ProverAsset) => {
      const response = await fetch(import.meta.env.BASE_URL + files[name], {
        mode: 'same-origin', credentials: 'omit', redirect: 'error',
      })
      if (!response.ok) throw new Error('Could not load a recovery proof file.')
      return new Uint8Array(await response.arrayBuffer())
    }
    const { proof } = await proveWithAssets(data.witness, data.manifestDigest, read, progress => send({ progress }))
    send({ proof })
  } catch {
    // Library errors can contain private inputs. Only return a generic failure.
    send({ failed: true })
  }
}
