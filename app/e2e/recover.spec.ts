import { copyFile, mkdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { expect, test, type Browser, type Page, type TestInfo } from '@playwright/test'
import { createPublicClient, getAddress, http, isAddressEqual, walletActions, zeroHash, type Address } from 'viem'
import { foundry } from 'viem/chains'
import { hostAbi, smrAbi } from '../src/backends/smr/abi'
import { parseLocator, restoreKit, type KitContext } from '../src/core/smr/kit'
import { decodeRequestFragment, decodeResponseFragment, matchApprovalResponse } from '../src/core/smr/payloads'

const password = 'correct horse battery staple'
const nextPassword = 'lilac morning at the station'
const rpc = createPublicClient({ chain: foundry, transport: http('http://127.0.0.1:8545') })
const screenshots = ['landing', 'protect-review', 'status', 'recover-progress', 'guardian-approve', 'proving', 'queued', 'recovery-success'] as const

async function capture(page: Page, name: typeof screenshots[number], info: TestInfo) {
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
  // Check the rendered page, including values which innerText does not report.
  const values = await page.locator('input:visible, textarea:visible').evaluateAll(fields =>
    fields.map(field => (field as HTMLInputElement | HTMLTextAreaElement).value))
  expect([await page.locator('body').innerText(), ...values].join(' ')).not.toMatch(/0x[0-9a-f]/i)
  await page.screenshot({ path: info.outputPath(name + '.png'), fullPage: true, animations: 'disabled', caret: 'hide' })
}

async function connectDemo(page: Page, index: number, address: Address) {
  const menu = page.getByTestId('wallet-menu')
  await menu.click()
  await page.getByTestId('demo-wallet-select').selectOption(address)
  await expect(menu).toContainText(`Anvil #${index}`)
  await menu.click()
}

async function addFriend(page: Page, label: string, identifier: string) {
  await page.getByTestId('friend-identifier').fill(identifier)
  await page.getByTestId('friend-label').fill(label)
  await page.getByTestId('friend-points').fill('50')
  await page.getByTestId('friend-add').click()
  if (identifier === 'carol.eth') {
    await expect(page.getByText('carol.eth points to', { exact: false })).toBeVisible()
    await page.getByRole('button', { name: 'Confirm and add friend' }).click()
  }
}

async function copyLink(page: Page, label: string) {
  await page.bringToFront()
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin })
  const button = page.getByRole('button', { name: label, exact: true })
  await button.click()
  await expect(button).toHaveText('Copied')
  return page.evaluate(() => navigator.clipboard.readText())
}

async function saveBackups(page: Page, info: TestInfo, context: KitContext, passphrase: string, accounts: readonly Address[]) {
  async function download(testId: string) {
    const [file] = await Promise.all([page.waitForEvent('download'), page.getByTestId(testId).click()])
    const path = info.outputPath(file.suggestedFilename())
    await file.saveAs(path)
    return path
  }

  await expect(page.getByTestId('kit-saved')).toBeDisabled()
  const kitPath = await download('kit-download')
  await expect(page.getByTestId('kit-saved')).toBeDisabled()
  const receiptPath = await download('locator-download')
  const receipt = parseLocator(await readFile(receiptPath, 'utf8'))
  const bytes = await readFile(kitPath)
  expect(bytes.subarray(0, 4).toString('ascii')).toBe('SMR1')
  const restored = await restoreKit(passphrase, receipt, bytes, receipt, context)
  expect(restored.threshold).toBe(100)
  expect(restored.guardians.map(g => [g.address, g.kind, g.weight]).sort()).toEqual(
    accounts.slice(1, 4).map(address => [address, 0, 50]).sort(),
  )
  expect(restored.guardians.find(g => isAddressEqual(g.address, accounts[3]))?.label).toContain('carol.eth')
  await page.getByTestId('kit-saved').check()
  return { kitPath, receiptPath, receipt }
}

async function unlock(page: Page, kit: { kitPath: string; receiptPath: string }, passphrase: string) {
  await page.getByTestId('kit-file').setInputFiles(kit.kitPath)
  await page.getByTestId('locator-file').setInputFiles(kit.receiptPath)
  await page.getByTestId('recovery-password').fill(passphrase)
  await page.getByTestId('unlock-kit').click()
  await expect(page.getByRole('heading', { name: 'Choose your new wallet' })).toBeVisible()
}

async function signInvitation(browser: Browser, link: string, index: number, address: Address, info: TestInfo) {
  const invitation = decodeRequestFragment(link, 31337)
  expect(invitation.signer).toBe(address)
  const friend = await browser.newPage()
  try {
    await friend.goto(link)
    await connectDemo(friend, index, address)
    const sign = friend.getByTestId('guardian-approve-signature')
    await expect(sign).toBeDisabled()
    await friend.getByTestId('guardian-confirm-friend').check()
    await expect(sign).toBeEnabled()
    if (index === 3) await capture(friend, 'guardian-approve', info)
    await sign.click()
    await expect(friend.getByRole('heading', { name: 'Send this back to your friend' })).toBeVisible()
    const response = await copyLink(friend, 'Copy response link')
    matchApprovalResponse(invitation, decodeResponseFragment(response, 31337))
    return response
  } finally {
    await friend.close()
  }
}

test('recover a protected account with two typed approvals and its browser proof', async ({ page, browser, request, baseURL }, info) => {
  expect(await rpc.getChainId()).toBe(foundry.id)
  const accounts = await rpc.extend(walletActions).getAddresses()
  const response = await request.get('/deployments/31337.json')
  expect(response.ok()).toBe(true)
  const config = await response.json()
  expect(config.profile).toBe('smr-v1')
  const account = getAddress(config.account)
  const module = getAddress(config.module)
  const context = { account, module, chainId: foundry.id, manifestDigest: config.manifestDigest }
  const readOwner = () => rpc.readContract({ address: account, abi: hostAbi, functionName: 'recoveryOwner' })
  const readPolicy = () => rpc.readContract({ address: module, abi: smrAbi, functionName: 'policyOf', args: [account] })
  expect(await readOwner()).toBe(accounts[0])
  expect((await readPolicy())[0]).toBe(0n)

  const initialKit = await test.step('Enroll three friends and activate the first policy after its delay', async () => {
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Account recovery', exact: true })).toBeVisible()
    await capture(page, 'landing', info)
    await page.getByTestId('landing-owner').click()
    await connectDemo(page, 0, accounts[0])
    await page.getByTestId('owner-protect').click()
    await page.getByTestId('setup-password').fill(password)
    await page.getByTestId('setup-password-confirm').fill(password)
    await page.getByTestId('setup-next-password').click()
    await addFriend(page, 'Alice', accounts[1])
    await addFriend(page, 'Ben', accounts[2])
    await addFriend(page, 'Carol', 'carol.eth')
    await page.getByTestId('setup-threshold').fill('100')
    await expect(page.getByTestId('friend-summary')).toContainText('Any 2 of these 3 friends')
    await page.getByTestId('setup-next-friends').click()
    await expect(page.getByRole('heading', { name: 'Review your protection' })).toBeVisible()
    await capture(page, 'protect-review', info)
    await page.getByTestId('setup-submit').click()
    const kit = await saveBackups(page, info, { ...context, epoch: 1n }, password, accounts)
    await page.getByTestId('setup-finish').click()
    await page.getByRole('link', { name: 'View protection status' }).click()
    await expect(page.getByTestId('status-activate')).toBeDisabled()
    await page.getByTestId('status-skip-delay').click()
    await page.getByTestId('status-activate').click()
    await expect(page.getByTestId('status-active')).toContainText('Your account is protected')
    await expect(page.getByTestId('status-epoch')).toHaveText('1')
    expect((await readPolicy())[2].commitment).toBe(kit.receipt.commitment)
    await capture(page, 'status', info)
    return kit
  })

  const successor = await test.step('Unlock the first kit and back up the signed successor before sending invitations', async () => {
    await page.getByRole('link', { name: 'Your account' }).click()
    await page.getByTestId('owner-recover').click()
    await connectDemo(page, 4, accounts[4])
    await unlock(page, initialKit, password)
    await page.getByTestId('successor-password').fill(nextPassword)
    await page.getByTestId('successor-password-confirm').fill(nextPassword)
    await page.getByTestId('request-label').fill('Alex')
    await page.getByTestId('request-message').fill('Please call me so we can check my new wallet together.')
    await page.getByTestId('prepare-successor').click()
    await expect(page.getByTestId('make-invitations')).toBeDisabled()
    const kit = await saveBackups(page, info, { ...context, epoch: 2n }, nextPassword, accounts)
    expect(kit.receipt.commitment).not.toBe(initialKit.receipt.commitment)
    await page.getByTestId('make-invitations').click()
    await expect(page.getByTestId('approval-points')).toHaveText('0 of 100 points')
    return kit
  })

  for (const { name, index } of [{ name: 'Alice', index: 1 }, { name: 'Carol (carol.eth)', index: 3 }]) {
    await test.step(`${name} reviews the destination and returns a typed approval`, async () => {
      const link = await copyLink(page, `Copy invitation for ${name}`)
      expect(decodeRequestFragment(link, 31337).request).toMatchObject({
        account, newOwner: accounts[4], epoch: 1n, nonce: 0n,
        nextCommitment: successor.receipt.commitment, nextSalt: successor.receipt.salt,
      })
      const reply = await signInvitation(browser, link, index, accounts[index], info)
      await page.getByTestId('approval-response').fill(reply)
      await page.getByTestId('add-response').click()
      const row = page.getByRole('listitem').filter({ has: page.getByText(name, { exact: true }) })
      await expect(row).toContainText('Signature received')
      if (index === 1) {
        await expect(page.getByTestId('approval-points')).toHaveText('50 of 100 points')
        await expect(page.getByTestId('schedule-recovery')).toBeDisabled()
        const label = await row.locator('strong').boundingBox()
        const chip = await row.locator('.address-chip').boundingBox()
        expect(label && chip && chip.x > label.x + label.width).toBeTruthy()
        await capture(page, 'recover-progress', info)
      }
    })
  }

  await test.step('Prove the quorum in Chromium, schedule and finalize after the clock advances', async () => {
    await expect(page.getByTestId('approval-points')).toHaveText('100 of 100 points')
    const worker = page.waitForEvent('worker', { predicate: w => w.url().includes('prover.worker') })
    await page.getByTestId('schedule-recovery').click()
    await worker
    await expect(page.getByText('Preparing your recovery proof…', { exact: true })).toBeVisible({ timeout: 90_000 })
    await capture(page, 'proving', info)
    await expect(page.getByTestId('recovery-window')).toBeVisible({ timeout: 120_000 })
    await expect(page.getByTestId('finalize-recovery')).toBeDisabled()
    expect(await readOwner()).toBe(accounts[0])
    expect((await readPolicy())[1]).toBe(1n)
    await capture(page, 'queued', info)
    await page.getByRole('button', { name: 'Skip waiting period (local demo only)' }).click()
    await page.getByTestId('finalize-recovery').click()
    await expect(page.getByTestId('recovery-success')).toContainText('Your account is now controlled by')
    expect(await readOwner()).toBe(accounts[4])
    expect(await readPolicy()).toEqual([2n, 0n, { commitment: successor.receipt.commitment, salt: successor.receipt.salt }])
    const [queued] = await rpc.readContract({ address: module, abi: smrAbi, functionName: 'pendingOf', args: [account] })
    expect(queued).toBe(zeroHash)
    await capture(page, 'recovery-success', info)
  })

  await test.step('Restore the downloaded successor on a fresh device and read its active epoch', async () => {
    const fresh = await browser.newPage({ baseURL })
    try {
      await fresh.goto('/owner/recover')
      await unlock(fresh, successor, nextPassword)
      await fresh.getByRole('link', { name: 'Your account' }).click()
      await fresh.getByTestId('owner-status').click()
      await expect(fresh.getByTestId('status-active')).toContainText('Your account is protected')
      await expect(fresh.getByTestId('status-epoch')).toHaveText('2')
      const stored = await fresh.evaluate(() => localStorage.length + sessionStorage.length)
      expect(stored).toBe(0)
    } finally {
      await fresh.close()
    }
  })

  if (process.env.SMR_UPDATE_SCREENSHOTS === '1') {
    const target = new URL('./screenshots/', import.meta.url)
    await mkdir(fileURLToPath(target), { recursive: true })
    for (const name of screenshots) await copyFile(info.outputPath(name + '.png'), fileURLToPath(new URL(name + '.png', target)))
  }
})
