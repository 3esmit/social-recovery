import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import suite from '../../circuits/recovery/manifest.json' with { type: 'json' }

type Asset = { path: string; bytes: number; sha256: string; url?: string; range?: boolean }
export const proofFiles: Record<string, Asset> = {
  'recovery.json': { ...suite.circuit.artifact },
  vk: { ...suite.verificationKey },
  'g1.dat': { ...suite.srs.compressedG1, bytes: suite.srs.compressedG1.rangeBytes, range: true,
    path: '.tools/crs/bn254_g1_compressed.dat' },
  'g2.dat': { ...suite.srs.g2, path: '.tools/crs/bn254_g2.dat' },
}

function check(bytes: Buffer, asset: Asset) {
  if (bytes.length !== asset.bytes || createHash('sha256').update(bytes).digest('hex') !== asset.sha256) {
    throw new Error('Invalid recovery proof asset: ' + asset.path + '. Restore the committed files or run ./scripts/zk-tools.sh.')
  }
  return bytes
}

// The G1 prefix covers only a small part of the upstream SRS. A fresh
// web-only checkout fetches that bounded range and checks it before use.
async function fetchSrs(asset: Asset, path: string) {
  if (!asset.url) throw new Error('Missing committed proof asset: ' + asset.path)
  const response = await fetch(asset.url, {
    headers: asset.range ? { Range: `bytes=0-${asset.bytes - 1}` } : {},
    signal: AbortSignal.timeout(90_000),
  })
  if (!response.body || response.status !== (asset.range ? 206 : 200)) {
    await response.body?.cancel()
    throw new Error('Could not download the recovery SRS. Run ./scripts/zk-tools.sh before starting the app.')
  }
  const reader = response.body.getReader()
  const bytes = Buffer.alloc(asset.bytes)
  let used = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (used + value.length > bytes.length) throw new Error('Recovery SRS response exceeds the pinned size.')
      bytes.set(value, used)
      used += value.length
    }
  } finally { await reader.cancel() }
  check(bytes.subarray(0, used), asset)
  await mkdir(dirname(path), { recursive: true })
  const temp = path + '.' + randomUUID()
  try { await writeFile(temp, bytes); await rename(temp, path) }
  finally { await rm(temp, { force: true }) }
  return bytes
}

export async function readProofAsset(name: string) {
  if (!Object.hasOwn(proofFiles, name)) throw new Error('Unknown recovery proof asset.')
  const asset = proofFiles[name]
  const path = fileURLToPath(new URL('../../' + asset.path, import.meta.url))
  try { return check(await readFile(path), asset) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' && asset.url) return fetchSrs(asset, path)
    throw error
  }
}
