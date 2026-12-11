import { Barretenberg, BackendType } from '@aztec-foundation/bb.js'
import { Noir } from '@noir-lang/noir_js'
import { bytesToHex, concatHex, type Hex } from 'viem'
import type { RecoveryWitness } from './model'
import { loadProverAssets, type ReadAsset } from './proverAssets'

export type { ProverAsset } from './proverAssets'

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const source = new Blob([Uint8Array.from(bytes)]).stream()
  return new Uint8Array(await new Response(source.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
}

const settings = { ipaAccumulation: false, oracleHashType: 'keccak', disableZk: false, optimizedSolidityVerifier: false }

/** Both the dedicated browser worker and the local Node smoke use the WASM backend.
 * Only the five public assets pass through the caller's loader. */
export async function proveWithAssets(
  input: RecoveryWitness, digest: Hex, read: ReadAsset, progress?: (message: string) => void,
) {
  progress?.('Checking your saved proof software…')
  const { artifact, acir, vk, g1, g2 } = await loadProverAssets(read, digest)
  const noir = new Noir(artifact)
  await noir.init()
  progress?.('Checking your recovery friends…')
  const witnessStart = performance.now()
  // The recovery circuit has no external oracle. Never log or forward witness data.
  const { witness } = await noir.execute(input, async () => { throw new Error('Unexpected circuit request.') })
  const witnessMs = performance.now() - witnessStart
  let plain: Uint8Array | undefined
  let api: Barretenberg | undefined
  try {
    plain = await gunzip(witness)
    const bytecode = await gunzip(acir)
    progress?.('Preparing your recovery proof…')
    api = await Barretenberg.new({ backend: BackendType.WasmWorker, threads: 8, skipSrsInit: true })
    await api.srsInitSrs({ pointsBuf: g1, numPoints: g1.length / 32, g2Point: g2 })
    const start = performance.now()
    const { proof, publicInputs } = await api.circuitProve({
      witness: plain, circuit: { name: 'recovery', bytecode, verificationKey: vk }, settings,
    })
    const provingMs = performance.now() - start
    progress?.('Verifying your proof on this device…')
    const { verified } = await api.circuitVerify({ proof, publicInputs, verificationKey: vk, settings })
    if (!verified || publicInputs.length !== 10 || input.limbs.length !== 10 ||
        publicInputs.some((word, i) => word.length !== 32 || BigInt(bytesToHex(word)) !== BigInt(input.limbs[i])) ||
        proof.length !== 322 || proof.some(word => word.length !== 32)) {
      throw new Error('The recovery proof did not verify. Unlock your kit and try again.')
    }
    return { proof: concatHex(proof.map(word => bytesToHex(word))), provingMs, witnessMs }
  } finally {
    witness.fill(0)
    plain?.fill(0)
    await api?.destroy()
  }
}
