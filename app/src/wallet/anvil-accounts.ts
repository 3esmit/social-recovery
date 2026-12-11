import { mnemonicToAccount } from 'viem/accounts'

// Public default Anvil development mnemonic. Never use these accounts for real funds.
const publicAnvilMnemonic = 'test test test test test test test test test test test junk'

export const demoAccounts = [0, 1, 2, 3, 4].map((addressIndex) =>
  mnemonicToAccount(publicAnvilMnemonic, { addressIndex }),
)
