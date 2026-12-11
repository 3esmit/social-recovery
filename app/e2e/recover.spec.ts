import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'
import { createPublicClient, getAddress, http, parseAbi, walletActions } from 'viem'
import { foundry } from 'viem/chains'

const password = 'correct horse battery staple'
const rpc = createPublicClient({ chain: foundry, transport: http('http://127.0.0.1:8545') })
const ownerAbi = parseAbi(['function owner() view returns (address)'])

async function screenshot(page: Page, name: string) {
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
  await page.screenshot({
    path: fileURLToPath(new URL(`./screenshots/${name}.png`, import.meta.url)),
    fullPage: true, animations: 'disabled', caret: 'hide',
  })
}

async function connectDemo(page: Page, index: number, address: string) {
  const menu = page.getByTestId('wallet-menu')
  await menu.click()
  await page.getByTestId('demo-wallet-select').selectOption(address)
  await expect(menu).toContainText(`Anvil #${index}`)
  await menu.click()
}

async function addFriend(page: Page, label: string, identifier: string) {
  await page.getByTestId('friend-identifier').fill(identifier)
  await page.getByTestId('friend-label').fill(label)
  await page.getByRole('button', { name: '50 points', exact: true }).click()
  await page.getByTestId('friend-add').click()
  if (identifier === 'carol.eth') {
    await expect(page.getByText('carol.eth resolves to', { exact: false })).toBeVisible()
    await page.getByRole('button', { name: 'Confirm and add friend' }).click()
  }
}

async function copyLink(page: Page, buttonName: string) {
  await page.bringToFront()
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin })
  const button = page.getByRole('button', { name: buttonName, exact: true })
  await button.click()
  await expect(button).toHaveText('Copied')
  return page.evaluate(() => navigator.clipboard.readText())
}

test('an owner recovers with a wallet approval and a signed ENS approval', async ({ page, browser, request }, testInfo) => {
  expect(await rpc.getChainId()).toBe(foundry.id)
  const accounts = await rpc.extend(walletActions).getAddresses()
  const manifest = await request.get('/deployments/31337.json')
  expect(manifest.ok()).toBe(true)
  const account = getAddress((await manifest.json()).account)
  const readOwner = () => rpc.readContract({ address: account, abi: ownerAbi, functionName: 'owner' })
  expect(await readOwner()).toBe(accounts[0])
  const kitPath = testInfo.outputPath('encrypted-kit.json')

  await test.step('Protect the account with three friends and save the kit', async () => {
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Account recovery', exact: true })).toBeVisible()
    await screenshot(page, 'landing')
    await page.getByTestId('landing-owner').click()
    await connectDemo(page, 0, accounts[0])
    await page.getByTestId('owner-protect').click()
    await page.getByTestId('setup-password').fill(password)
    await page.getByTestId('setup-password-confirm').fill(password)
    await page.getByTestId('setup-next-password').click()
    await addFriend(page, 'Alice', accounts[1])
    await addFriend(page, 'Ben', accounts[2])
    await addFriend(page, 'Carol', 'carol.eth')
    await expect(page.getByTestId('friend-summary')).toContainText('Any 2 of these 3 friends')
    await page.getByTestId('setup-delay').selectOption({ label: 'No delay' })
    await page.getByTestId('setup-next-friends').click()
    await expect(page.getByRole('heading', { name: 'Review your protection' })).toBeVisible()
    await screenshot(page, 'protect-review')
    await page.getByTestId('setup-submit').click()
    await expect(page.getByRole('heading', { name: 'Save your recovery kit' })).toBeVisible()
    const downloaded = page.waitForEvent('download')
    await page.getByTestId('kit-download').click()
    await (await downloaded).saveAs(kitPath)
    await page.getByTestId('kit-saved').check()
    await page.getByTestId('setup-finish').click()
    await page.getByRole('link', { name: 'View protection status' }).click()
    await expect(page.getByTestId('status-active')).toContainText('Your account is protected')
    await expect(page.getByTestId('status-active')).toContainText('No delay')
    await expect(page.getByTestId('status-nonce')).toHaveText('0')
    await screenshot(page, 'status')
  })

  const invitations = await test.step('Open the downloaded kit from the new wallet and invite two friends', async () => {
    await page.getByRole('link', { name: 'Your account' }).click()
    await page.getByTestId('owner-recover').click()
    await connectDemo(page, 4, accounts[4])
    await page.getByTestId('kit-file').setInputFiles(kitPath)
    await page.getByTestId('recovery-password').fill(password)
    await page.getByTestId('unlock-kit').click()
    await expect(page.getByRole('radio', { name: 'My connected wallet' })).toBeChecked()
    await page.getByTestId('request-label').fill('Alex')
    await page.getByTestId('request-message').fill('Please call me so we can check my new wallet together.')
    await page.getByTestId('make-invitations').click()
    await expect(page.getByTestId('approval-points')).toHaveText('0 of 100 points')
    const alice = await copyLink(page, 'Copy invitation for Alice')
    const carol = await copyLink(page, 'Copy invitation for Carol')
    expect(alice).not.toBe(carol)
    return { alice, carol }
  })

  await test.step('Alice approves onchain from her own browser session', async () => {
    const friend = await browser.newPage()
    try {
      await friend.goto(invitations.alice)
      await connectDemo(friend, 1, accounts[1])
      await expect(friend.getByTestId('guardian-approve-onchain')).toBeDisabled()
      await friend.getByTestId('guardian-confirm-friend').check()
      await friend.getByTestId('guardian-approve-onchain').click()
      await expect(friend.getByRole('heading', { name: 'Send this back to your friend' })).toBeVisible()
    } finally {
      await friend.close()
    }
    await page.getByRole('button', { name: 'Refresh approvals' }).click()
    await expect(page.getByTestId('friend-approval-0')).toContainText('Approved onchain')
    await expect(page.getByTestId('approval-points')).toHaveText('50 of 100 points')
    await expect(page.getByTestId('recover-now')).toBeDisabled()
    await screenshot(page, 'recover-progress')
  })

  const response = await test.step('Carol confirms her ENS identity and sends a signed reply', async () => {
    const friend = await browser.newPage()
    try {
      await friend.goto(invitations.carol)
      await connectDemo(friend, 3, accounts[3])
      await expect(friend.getByTestId('guardian-use-ens')).toBeChecked()
      await expect(friend.getByTestId('guardian-ens-name')).toHaveValue('carol.eth')
      await friend.getByTestId('guardian-check-ens').click()
      await expect(friend.getByText('Confirmed. This name points to', { exact: false })).toBeVisible()
      await friend.getByTestId('guardian-confirm-friend').check()
      await expect(friend.getByTestId('guardian-approve-signature')).toBeEnabled()
      await screenshot(friend, 'guardian-approve')
      await friend.getByTestId('guardian-approve-signature').click()
      return await copyLink(friend, 'Copy response link')
    } finally {
      await friend.close()
    }
  })

  await test.step('Recover with the two selected approvals and verify the onchain owner', async () => {
    await page.getByTestId('approval-response').fill(response)
    await page.getByTestId('add-response').click()
    await expect(page.getByTestId('friend-approval-2')).toContainText('Signature received')
    await expect(page.getByTestId('friend-approval-1')).toContainText('Waiting for approval')
    await expect(page.getByTestId('approval-points')).toHaveText('100 of 100 points')
    await page.getByTestId('recover-now').click()
    await expect(page.getByTestId('recovery-success')).toContainText('Your account is now controlled by')
    expect(await readOwner()).toBe(accounts[4])
    await screenshot(page, 'recovery-success')
  })
})
