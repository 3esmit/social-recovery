import {
  encodeFunctionData,
  isAddressEqual,
  padHex,
  parseAbi,
  recoverAddress,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem'
import type { Approval } from '../../core/smr/model'

const secp256k1Order = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n
const walletAbi = parseAbi(['function isValidSignature(bytes32,bytes) view returns (bytes4)'])
const canonicalMagic = padHex('0x1626ba7e', { size: 32, dir: 'right' })

export async function validSignature(rpc: PublicClient, module: Address, digest: Hex, approval: Approval) {
  const { kind, signer, signature } = approval
  if (isAddressEqual(signer, zeroAddress)) return false
  if (kind === 0) {
    if (!/^0x[\da-f]{128}(1b|1c)$/i.test(signature)) return false
    const r = BigInt(signature.slice(0, 66))
    const s = BigInt('0x' + signature.slice(66, 130))
    if (!r || r >= secp256k1Order || !s || s > secp256k1Order / 2n) return false
    try {
      return isAddressEqual(await recoverAddress({ hash: digest, signature }), signer)
    } catch {
      return false
    }
  }
  if (kind !== 1) return false
  const code = await rpc.getCode({ address: signer })
  if (!code || code === '0x') return false
  // Read raw return bytes: ABI decoding alone accepts trailing data. The transaction's
  // module enforces STATICCALL and bounds the return copy during full batch simulation.
  try {
    // Use eth_call directly so a wallet's OffchainLookup revert cannot send this
    // private reply to a gateway. Schedule simulates the actual STATICCALL later.
    const data = encodeFunctionData({ abi: walletAbi, functionName: 'isValidSignature', args: [digest, signature] })
    const result = await rpc.request({ method: 'eth_call', params: [{ from: module, to: signer, data }, 'latest'] })
    return result.toLowerCase() === canonicalMagic
  } catch {
    return false
  }
}
