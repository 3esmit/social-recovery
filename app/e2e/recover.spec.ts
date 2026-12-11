import { copyFile, mkdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { expect, test, type Browser, type Locator, type Page, type TestInfo } from '@playwright/test'
import { createPublicClient, createTestClient, getAddress, http, isAddressEqual, walletActions, zeroHash, type Address } from 'viem'
import { foundry } from 'viem/chains'
import { hostAbi, smrAbi } from '../src/backends/smr/abi'
import { parseLocator, restoreKit, type KitContext } from '../src/core/smr/kit'
import { decodeRequestFragment, decodeResponseFragment, matchApprovalResponse } from '../src/core/smr/payloads'

const password = 'correct horse battery staple'
const nextPassword = 'lilac morning at the station'
const rpc = createPublicClient({ chain: foundry, transport: http('http://127.0.0.1:8545') })
const screenshots = ['landing', 'protect-review', 'status', 'recover-progress', 'guardian-approve', 'proving', 'queued', 'recovery-success'] as const

const uikitScreens = new URL('./screenshots/uikit/', import.meta.url)

async function capture(page: Page, name: string, info: TestInfo, options: {
  legacy?: typeof screenshots[number]; mobile?: boolean; at?: Locator
} = {}) {
  const desktop = page.viewportSize()!
  if (options.mobile) await page.setViewportSize({ width: 375, height: 812 })
  try {
    await page.evaluate(async () => {
      await document.fonts.ready
      window.scrollTo({ top: 0, behavior: 'instant' })
    })
    if (options.at) await options.at.evaluate(element => {
      element.scrollIntoView({ block: 'nearest', behavior: 'instant' })
      const extra = element.getBoundingClientRect().bottom - window.innerHeight + 16
      if (extra > 0) window.scrollBy({ top: extra, behavior: 'instant' })
    })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width)
    // Check the rendered page, including values which innerText does not report.
    const values = await page.locator('input:visible, textarea:visible').evaluateAll(fields =>
      fields.map(field => (field as HTMLInputElement | HTMLTextAreaElement).value))
    expect([await page.locator('body').innerText(), ...values].join(' ')).not.toMatch(/0x[0-9a-f]/i)
    const filename = name + '.png'
    const path = info.outputPath(filename)
    await page.screenshot({ path, animations: 'disabled', caret: 'hide' })
    if (options.legacy) {
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
      await page.screenshot({ path: info.outputPath(options.legacy + '.png'), fullPage: true, animations: 'disabled', caret: 'hide' })
    }
    if (process.env.SMR_UPDATE_SCREENSHOTS === '1') {
      await mkdir(fileURLToPath(uikitScreens), { recursive: true })
      await copyFile(path, fileURLToPath(new URL(filename, uikitScreens)))
    }
  } finally {
    if (options.mobile) await page.setViewportSize(desktop)
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
  }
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

async function saveBackups(page: Page, info: TestInfo, context: KitContext, passphrase: string, accounts: readonly Address[],
  captureBeforeConfirm?: () => Promise<void>) {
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
  await captureBeforeConfirm?.()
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
    if (index === 3) {
      await capture(friend, '23-guardian-request-review', info)
      await capture(friend, '35-mobile-guardian', info, { mobile: true })
    }
    await friend.getByTestId('guardian-confirm-friend').check()
    await expect(sign).toBeEnabled()
    if (index === 3) {
      const confirmation = friend.getByRole('region', { name: 'Confirm with your friend' })
      await capture(friend, '24-guardian-ready-to-sign', info, { legacy: 'guardian-approve', at: confirmation })
      await capture(friend, '36-mobile-guardian-sign', info, { mobile: true, at: confirmation })
    }
    await sign.click()
    await expect(friend.getByRole('heading', { name: 'Send this back to your friend' })).toBeVisible()
    const response = await copyLink(friend, 'Copy response link')
    if (index === 3) await capture(friend, '25-guardian-signed-reply', info)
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
  const chain = createTestClient({ chain: foundry, mode: 'anvil', transport: http('http://127.0.0.1:8545') })
  const readQueue = () => rpc.readContract({ address: module, abi: smrAbi, functionName: 'pendingOf', args: [account] })

  const initialKit = await test.step('Enroll three friends and activate the first policy after its delay', async () => {
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Keep your wallet safe with the people you trust.', exact: true })).toBeVisible()
    await capture(page, '01-landing', info, { legacy: 'landing' })
    await capture(page, '31-mobile-landing', info, { mobile: true })
    await page.getByTestId('landing-owner').click()
    await connectDemo(page, 0, accounts[0])
    await capture(page, '02-owner-actions', info)
    await page.getByTestId('wallet-menu').click()
    await capture(page, '03-wallet-connected-menu', info)
    await page.getByTestId('wallet-menu').click()
    await page.getByTestId('owner-protect').click()
    await expect(page.getByTestId('setup-next-password')).toBeEnabled()
    await capture(page, '04-setup-password', info)
    await page.getByTestId('setup-password').fill(password)
    await page.getByTestId('setup-password-confirm').fill(password)
    await page.getByTestId('setup-next-password').click()
    await expect(page.getByRole('heading', { name: 'No friends added yet' })).toBeVisible()
    await capture(page, '05-setup-empty-friends', info)
    await capture(page, '32-mobile-setup', info, { mobile: true })
    await addFriend(page, 'Alice', accounts[1])
    await addFriend(page, 'Ben', accounts[2])
    await addFriend(page, 'Carol', 'carol.eth')
    await page.getByTestId('setup-threshold').fill('100')
    await expect(page.getByTestId('friend-summary')).toContainText('Any 2 of these 3 friends')
    await capture(page, '06-setup-friends', info, { at: page.getByTestId('friend-summary') })
    await page.getByTestId('setup-next-friends').click()
    await expect(page.getByRole('heading', { name: 'Review your protection' })).toBeVisible()
    await capture(page, '07-setup-review', info, { legacy: 'protect-review' })
    await page.getByTestId('setup-submit').click()
    await expect(page.getByTestId('kit-download')).toBeEnabled()
    await capture(page, '08-setup-backup-locked', info)
    const kit = await saveBackups(page, info, { ...context, epoch: 1n }, password, accounts, async () => {
      await page.getByText('Get a text copy (optional)', { exact: true }).click()
      await capture(page, '09-setup-backup-verified', info)
    })
    await page.getByTestId('setup-finish').click()
    await expect(page.getByTestId('setup-complete')).toBeVisible()
    await capture(page, '10-setup-pending-activation', info)
    await page.getByRole('link', { name: 'View protection status' }).click()
    await expect(page.getByTestId('status-activate')).toBeDisabled()
    await expect(page.getByTestId('status-countdown')).toBeVisible()
    await capture(page, '11-status-pending', info)
    await page.getByTestId('status-skip-delay').click()
    await page.getByTestId('status-activate').click()
    await expect(page.getByTestId('status-active')).toContainText('Your account is protected')
    await expect(page.getByTestId('status-epoch')).toHaveText('1')
    expect((await readPolicy())[2].commitment).toBe(kit.receipt.commitment)
    await capture(page, '12-status-active', info, { legacy: 'status' })
    await capture(page, '33-mobile-status', info, { mobile: true, at: page.getByRole('link', { name: 'Change protection' }) })
    return kit
  })

  const successor = await test.step('Unlock the first kit and back up the signed successor before sending invitations', async () => {
    await page.getByRole('link', { name: 'Your account' }).click()
    await page.getByTestId('owner-recover').click()
    await connectDemo(page, 4, accounts[4])
    await capture(page, '13-recovery-unlock', info)
    await page.getByTestId('kit-file').setInputFiles({ name: 'oversized-kit.smr', mimeType: 'application/octet-stream', buffer: Buffer.alloc(2 * 1024 * 1024 + 1) })
    await expect(page.getByText('File too large')).toBeVisible()
    await capture(page, '14-recovery-file-error', info)
    await page.getByTestId('kit-file').setInputFiles([])
    const drop = await page.evaluateHandle(() => {
      const transfer = new DataTransfer()
      transfer.items.add(new File(['sample'], 'demo-kit.smr'))
      return transfer
    })
    try {
      await page.locator('.file-drop').first().dispatchEvent('dragover', { dataTransfer: drop })
      await expect(page.getByText('Release to select file')).toBeVisible()
      await capture(page, '15-recovery-file-drag', info)
    } finally {
      await drop.dispose()
    }
    await page.getByTestId('kit-file').setInputFiles(initialKit.kitPath)
    await page.getByTestId('locator-file').setInputFiles(initialKit.receiptPath)
    await expect(page.getByText('Ready', { exact: true })).toHaveCount(2)
    await capture(page, '16-recovery-files-loaded', info)
    await page.getByTestId('recovery-password').fill(password)
    await page.getByTestId('unlock-kit').click()
    await expect(page.getByRole('heading', { name: 'Choose your new wallet' })).toBeVisible()
    await capture(page, '17-recovery-successor-wallet', info, { at: page.getByTestId('prepare-successor') })
    await page.getByTestId('successor-password').fill(nextPassword)
    await page.getByTestId('successor-password-confirm').fill(nextPassword)
    await page.getByTestId('request-label').fill('Alex')
    await page.getByTestId('request-message').fill('Please call me so we can check my new wallet together.')
    await page.getByTestId('prepare-successor').click()
    await expect(page.getByTestId('make-invitations')).toBeDisabled()
    const kit = await saveBackups(page, info, { ...context, epoch: 2n }, nextPassword, accounts,
      () => capture(page, '18-recovery-successor-backup', info))
    expect(kit.receipt.commitment).not.toBe(initialKit.receipt.commitment)
    await page.getByTestId('make-invitations').click()
    await expect(page.getByTestId('approval-points')).toHaveText('0 of 100 points')
    await capture(page, '19-recovery-approvals-waiting', info)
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
        const label = await row.getByText(name, { exact: true }).boundingBox()
        const chip = await row.locator('.address-chip').boundingBox()
        expect(label && chip && chip.x > label.x + label.width).toBeTruthy()
        await capture(page, '20-recovery-approvals-partial', info, { legacy: 'recover-progress' })
      }
    })
  }

  await test.step('Prove the quorum in Chromium, schedule and finalize after the clock advances', async () => {
    await expect(page.getByTestId('approval-points')).toHaveText('100 of 100 points')
    await capture(page, '21-recovery-approvals-complete', info, { at: page.getByTestId('schedule-recovery') })
    const worker = page.waitForEvent('worker', { predicate: w => w.url().includes('prover.worker') })
    await page.getByTestId('schedule-recovery').click()
    await worker
    await expect(page.getByText('Preparing your recovery proof…', { exact: true })).toBeVisible({ timeout: 90_000 })
    await capture(page, '26-recovery-proving', info, { legacy: 'proving' })
    await expect(page.getByTestId('recovery-window')).toBeVisible({ timeout: 120_000 })
    await expect(page.getByTestId('finalize-recovery')).toBeDisabled()
    expect(await readOwner()).toBe(accounts[0])
    expect((await readPolicy())[1]).toBe(1n)
    await expect(page.getByTestId('cancel-scheduled-recovery')).toHaveCount(0)
    const checkpoint = await chain.snapshot()
    const [digest] = await readQueue()
    await connectDemo(page, 0, accounts[0])
    await expect(page.getByTestId('cancel-scheduled-recovery')).toBeEnabled()
    await capture(page, '27-recovery-scheduled', info, { legacy: 'queued' })
    await capture(page, '34-mobile-recovery-scheduled', info, { mobile: true })
    await page.getByTestId('cancel-scheduled-recovery').click()
    await expect(page.getByRole('heading', { name: 'This request has closed' })).toBeVisible()
    expect((await readQueue())[0]).toBe(zeroHash)
    expect(await readOwner()).toBe(accounts[0])
    await capture(page, '28-recovery-cancelled', info)
    // Restore the disposable chain checkpoint to exercise the alternative finalize action on the same real proof.
    await chain.revert({ id: checkpoint })
    expect((await readQueue())[0]).toBe(digest)
    await connectDemo(page, 4, accounts[4])
    await expect(page.getByTestId('recovery-window')).toBeVisible()
    await page.getByRole('button', { name: 'Skip waiting period (local demo only)' }).click()
    await expect(page.getByTestId('finalize-recovery')).toBeEnabled()
    await capture(page, '29-recovery-ready-to-finalize', info)
    await page.getByTestId('finalize-recovery').click()
    await expect(page.getByTestId('recovery-success')).toContainText('Your account is now controlled by')
    expect(await readOwner()).toBe(accounts[4])
    expect(await readPolicy()).toEqual([2n, 0n, { commitment: successor.receipt.commitment, salt: successor.receipt.salt }])
    const [queued] = await rpc.readContract({ address: module, abi: smrAbi, functionName: 'pendingOf', args: [account] })
    expect(queued).toBe(zeroHash)
    await capture(page, '30-recovery-success', info, { legacy: 'recovery-success' })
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

  await test.step('Uninstall protection only after the new owner confirms', async () => {
    await page.getByRole('link', { name: 'View active protection' }).click()
    await expect(page.getByTestId('status-epoch')).toHaveText('2')
    await page.getByText('Uninstall recovery protection', { exact: true }).click()
    const uninstall = page.getByTestId('status-uninstall')
    await expect(uninstall).toBeDisabled()
    await page.getByRole('checkbox', { name: 'I understand and want to remove recovery protection.' }).check()
    await expect(uninstall).toBeEnabled()
    await capture(page, '37-status-uninstall-confirmation', info, { at: uninstall })
    await uninstall.click()
    await expect(page.getByTestId('status-success')).toHaveText('Recovery protection was uninstalled.')
    await expect(page.getByTestId('status-active')).toContainText('Protection is off')
    expect(await readOwner()).toBe(accounts[4])
    expect((await readPolicy())[2].commitment).toBe(zeroHash)
    await capture(page, '38-status-uninstalled', info)
  })

  if (process.env.SMR_UPDATE_SCREENSHOTS === '1') {
    const target = new URL('./screenshots/', import.meta.url)
    await mkdir(fileURLToPath(target), { recursive: true })
    for (const name of screenshots) await copyFile(info.outputPath(name + '.png'), fileURLToPath(new URL(name + '.png', target)))
  }
})

test('the shell and public entry screens render on the same fresh-anvil server', async ({ page }, info) => {
  await test.step('Selecting a file clears any leftover drag state', async () => {
    await page.goto('/owner/recover')
    await expect(page.getByTestId('unlock-kit')).toBeEnabled()
    const input = page.getByTestId('kit-file')
    const zone = page.locator('.file-drop').filter({ has: input })
    const transfer = await page.evaluateHandle(() => {
      const data = new DataTransfer()
      data.items.add(new File(['fixture'], 'fixture.smr'))
      return data
    })
    try {
      await zone.dispatchEvent('dragover', { dataTransfer: transfer })
      await expect(zone.getByText('Release to select file')).toBeVisible()
      await input.setInputFiles({ name: 'selected.smr', mimeType: 'application/octet-stream', buffer: Buffer.from('fixture') })
      await expect(zone.getByText('selected.smr', { exact: true })).toBeVisible()
      await expect(zone.getByText('Ready', { exact: true })).toBeVisible()
    } finally {
      await transfer.dispose()
    }
  })

  await page.goto('/guardian')
  await expect(page.getByTestId('guardian-request-input')).toBeVisible()
  await capture(page, '22-guardian-open-request', info)
  await page.getByTestId('wallet-menu').click()
  await expect(page.getByTestId('connect-injected')).toBeVisible()
  await capture(page, '39-wallet-disconnected-menu', info)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('wallet-menu')).toBeFocused()
  await expect(page.getByTestId('connect-injected')).toBeHidden()
  await page.goto('/guardian#request=broken')
  await expect(page.getByRole('alert')).toContainText('This request could not be opened')
  await capture(page, '40-guardian-invalid-request', info)
  await page.goto('/missing')
  await expect(page.getByRole('heading', { name: 'Page unavailable' })).toBeVisible()
  await capture(page, '41-page-unavailable', info)
  await page.keyboard.press('Tab')
  const skip = page.getByRole('link', { name: 'Skip to content' })
  await expect(skip).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('main')).toBeFocused()
})
