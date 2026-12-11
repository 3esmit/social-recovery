// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { loadEncryptedKit, listSavedKitAccounts, saveEncryptedKit } from './savedKit'
import { newKdf } from './kdf'

const context = {
  chainId: 31337, recoveryContract: '0x1111111111111111111111111111111111111111',
  account: '0x2222222222222222222222222222222222222222',
} as const

afterEach(() => localStorage.clear())

it('only accepts an encrypted envelope at the storage boundary and isolates deployments', () => {
  expect(() => saveEncryptedKit(context, '{"password":"unsealed"}')).toThrow()
  expect(localStorage.length).toBe(0)
  const envelope = JSON.stringify({ format: 'erc2429-recovery-kit', v: 1, kdf: newKdf(),
    iv: '0x' + '01'.repeat(12), ciphertext: '0x' + '23'.repeat(64) })
  saveEncryptedKit(context, envelope)
  expect(loadEncryptedKit(context)).toEqual(envelope)
  expect(listSavedKitAccounts(context)).toEqual([context.account])
  expect(listSavedKitAccounts({ ...context, chainId: 1 })).toEqual([])
  expect(loadEncryptedKit({ ...context, chainId: 1 })).toBeNull()
})
