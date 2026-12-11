import { getAddress, isAddress, sha256, type Address, type Hex } from 'viem'
import suite from '../../../../circuits/recovery/manifest.json'

export type ProverAsset = 'manifest' | 'artifact' | 'vk' | 'g1' | 'g2'
export type ReadAsset = (name: ProverAsset) => Promise<Uint8Array>
export type RuntimeIdentity = { address: Address; runtimeBytes: number; runtimeCodeKeccak256: Hex }

function runtime(value: unknown): RuntimeIdentity {
  if (typeof value !== 'object' || value === null) throw new Error('Missing contract identity in the recovery manifest.')
  const { address, runtimeBytes, runtimeCodeKeccak256 } = value as Record<string, unknown>
  if (typeof address !== 'string' || !isAddress(address, { strict: false }) ||
      typeof runtimeBytes !== 'number' || !Number.isSafeInteger(runtimeBytes) || runtimeBytes < 1 ||
      typeof runtimeCodeKeccak256 !== 'string' || !/^0x[\da-f]{64}$/i.test(runtimeCodeKeccak256)) {
    throw new Error('The recovery manifest contains an invalid contract identity. Check the deployment.')
  }
  return { address: getAddress(address), runtimeBytes, runtimeCodeKeccak256: runtimeCodeKeccak256 as Hex }
}

/** Authenticate the saved content address before reading any manifest field. Only
 * deployment bindings vary between installations of this exact proving suite. */
export function authenticateManifest(raw: Uint8Array, expectedDigest: Hex) {
  if (raw.length > 64 * 1024 || sha256(raw) !== expectedDigest.toLowerCase()) {
    throw new Error('The proof manifest does not match your saved recovery receipt. Check the deployment.')
  }
  const manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
  if (manifest?.suite?.nargo !== suite.suite.nargo || manifest.suite.barretenberg !== suite.suite.barretenberg ||
      manifest.suite.flavor !== suite.suite.flavor || manifest.suite.verifierTarget !== 'evm' ||
      manifest?.circuit?.artifact?.sha256 !== suite.circuit.artifact.sha256 ||
      manifest.circuit.acirBytecodeSha256 !== suite.circuit.acirBytecodeSha256 ||
      manifest?.verificationKey?.sha256 !== suite.verificationKey.sha256 ||
      manifest.verificationKey.moduleKeyId !== suite.verificationKey.moduleKeyId ||
      manifest?.provingKey?.sha256 !== suite.provingKey.sha256 ||
      manifest?.srs?.compressedG1?.sha256 !== suite.srs.compressedG1.sha256 ||
      manifest?.srs?.g2?.sha256 !== suite.srs.g2.sha256 ||
      manifest?.deployment?.generatedVerifier?.runtimeCodeKeccak256 !== suite.deployment.generatedVerifier.runtimeCodeKeccak256) {
    throw new Error('This recovery uses a different proof suite. Open an app that supports the saved suite.')
  }
  const deployment = manifest.deployment
  const chainId: unknown = deployment.chainId
  if (typeof chainId !== 'number' || !Number.isSafeInteger(chainId) || chainId < 1) {
    throw new Error('The recovery manifest has an invalid network. Check the deployment.')
  }
  return {
    deployment: {
      chainId, module: runtime(deployment.module), host: runtime(deployment.host),
      adapter: runtime(deployment.adapter), generatedVerifier: runtime(deployment.generatedVerifier),
    },
    verificationKey: { ...suite.verificationKey, moduleKeyId: suite.verificationKey.moduleKeyId as Hex },
  }
}

async function checkDigest(bytes: Uint8Array, expected: string) {
  // A fresh ArrayBuffer also handles Node Buffer slices without hashing the entire slab.
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes)))
  const hex = Array.from(digest, b => b.toString(16).padStart(2, '0')).join('')
  if (hex !== expected) throw new Error('A proof file failed its integrity check. Reload the app and try again.')
}

export async function loadProverAssets(read: ReadAsset, expectedDigest: Hex) {
  authenticateManifest(await read('manifest'), expectedDigest)
  const [artifactBytes, vk, g1, g2] = await Promise.all([read('artifact'), read('vk'), read('g1'), read('g2')])
  const pins = suite.srs
  if (artifactBytes.length !== suite.circuit.artifact.bytes || vk.length !== suite.verificationKey.bytes ||
      g1.length !== pins.compressedG1.rangeBytes || g2.length !== pins.g2.bytes) {
    throw new Error('A proof file is incomplete. Reload the app and try again.')
  }
  await Promise.all([
    checkDigest(artifactBytes, suite.circuit.artifact.sha256), checkDigest(vk, suite.verificationKey.sha256),
    checkDigest(g1, pins.compressedG1.sha256), checkDigest(g2, pins.g2.sha256),
  ])
  const artifact = JSON.parse(new TextDecoder().decode(artifactBytes)) as import('@noir-lang/noir_js').CompiledCircuit
  const acir = Uint8Array.from(atob(artifact.bytecode), c => c.charCodeAt(0))
  await checkDigest(acir, suite.circuit.acirBytecodeSha256)

  const parts = [acir, vk, g1, g2]
  const framed = new Uint8Array(parts.reduce((size, part) => size + 8 + part.byteLength, 0))
  const lengths = new DataView(framed.buffer)
  let offset = 0
  for (const part of parts) {
    lengths.setBigUint64(offset, BigInt(part.byteLength))
    framed.set(part, offset + 8)
    offset += 8 + part.byteLength
  }
  await checkDigest(framed, suite.provingKey.sha256)
  return { artifact, acir, vk, g1, g2 }
}
