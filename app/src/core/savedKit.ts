import { getAddress, type Address } from 'viem'
import { assertEncryptedKit } from './kit'

type KitAccount = { chainId: number; recoveryContract: Address; account: Address }

function key({ chainId, recoveryContract, account }: KitAccount) {
  return `erc2429:kit:${chainId}:${recoveryContract.toLowerCase()}:${account.toLowerCase()}`
}

/** Look up only account identifiers for the current chain and singleton. */
export function listSavedKitAccounts({ chainId, recoveryContract }: Omit<KitAccount, 'account'>): Address[] {
  const prefix = `erc2429:kit:${chainId}:${recoveryContract.toLowerCase()}:`
  const accounts: Address[] = []
  try {
    for (let i = 0; i < localStorage.length; ++i) {
      const entry = localStorage.key(i)
      if (entry?.startsWith(prefix)) {
        const address = entry.slice(prefix.length)
        if (/^0x[0-9a-f]{40}$/.test(address)) accounts.push(getAddress(address))
      }
    }
  } catch { /* Private browsing may disable all storage. File and paste still work. */ }
  return accounts
}

/** Only a validated encrypted envelope may cross the browser storage boundary. */
export function saveEncryptedKit(context: KitAccount, text: string): void {
  assertEncryptedKit(text)
  localStorage.setItem(key(context), text)
}

export function loadEncryptedKit(context: KitAccount): string | null {
  try {
    const text = localStorage.getItem(key(context))
    if (text !== null) assertEncryptedKit(text)
    return text
  } catch {
    return null
  }
}
