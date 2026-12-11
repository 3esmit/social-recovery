// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { POINT } from '../../core/weights'
import { CollectApprovals, type CollectionRow } from './CollectApprovals'

afterEach(cleanup)

const owner = '0x1111111111111111111111111111111111111111'
const carol: CollectionRow = {
  guardian: { kind: 'ens', label: 'Carol', ensName: 'carol.eth', ensNode: `0x${'12'.repeat(32)}`, weight: String(80n * POINT) },
  invitation: 'http://localhost/guardian#request=one', status: 'waiting', selected: false,
}
const ada: CollectionRow = {
  guardian: { kind: 'address', label: 'Ada', address: '0x2222222222222222222222222222222222222222', weight: String(40n * POINT) },
  invitation: 'http://localhost/guardian#request=two', status: 'waiting', selected: false,
}
const handlers = {
  onSelect: vi.fn(), onImport: vi.fn(async () => true), onRecover: vi.fn(),
  newOwner: owner, busy: false, canWrite: true,
} as const

it('separates each friend’s name from their address or ENS name', () => {
  render(<CollectApprovals {...handlers} rows={[carol, ada]} />)
  expect(screen.getByTestId('friend-approval-0').textContent).toContain('Carol carol.eth')
  expect(screen.getByTestId('friend-approval-1').textContent).toContain('Ada 0x2222…2222')
})

it('counts the extra friends needed and enables recovery only for a selected quorum on the right chain', () => {
  const view = render(<CollectApprovals {...handlers} rows={[carol, ada]} />)
  const recover = screen.getByRole<HTMLButtonElement>('button', { name: 'Recover now' })
  expect(screen.getByDisplayValue(carol.invitation).closest('details')?.open).toBe(false)
  expect(screen.getByText('Waiting for at least 2 more approvals.')).toBeTruthy()
  expect(recover.disabled).toBe(true)
  const approved: CollectionRow[] = [
    { ...carol, status: 'onchain', selected: true }, { ...ada, status: 'signature', selected: false },
  ]
  view.rerender(<CollectApprovals {...handlers} rows={approved} />)
  expect(screen.getByText('80 of 100 points')).toBeTruthy()
  expect(recover.disabled).toBe(true)
  fireEvent.click(screen.getByRole('checkbox', { name: /Include Ada/ }))
  expect(handlers.onSelect).toHaveBeenCalledWith(1, true)
  const selected = approved.map(friend => ({ ...friend, selected: true }))
  view.rerender(<CollectApprovals {...handlers} rows={selected} canWrite={false} />)
  expect(screen.getByText('120 of 100 points')).toBeTruthy()
  expect(recover.disabled).toBe(true)
  view.rerender(<CollectApprovals {...handlers} rows={selected} />)
  fireEvent.click(recover)
  expect(handlers.onRecover).toHaveBeenCalledOnce()
})

it('keeps a rejected response available to correct and clears it after acceptance', async () => {
  const onImport = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  render(<CollectApprovals {...handlers} rows={[carol]} initialResponse="#response=example" onImport={onImport} />)
  const reply = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Response link or payload' })
  expect(onImport).not.toHaveBeenCalled()
  const submit = screen.getByRole('button', { name: 'Check response' })
  fireEvent.click(submit)
  await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1))
  expect(reply.value).toBe('#response=example')
  fireEvent.click(submit)
  await waitFor(() => expect(reply.value).toBe(''))
})

it('can resume confirmation after approvals are consumed or the wallet is disconnected', () => {
  const onRecover = vi.fn()
  render(<CollectApprovals {...handlers} onRecover={onRecover} rows={[carol, ada]} awaitingExecution canWrite={false} />)
  expect(screen.queryByRole('textbox', { name: 'Response link or payload' })).toBeNull()
  expect(screen.queryByRole('checkbox')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Recover now' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Resume confirmation' }))
  expect(onRecover).toHaveBeenCalledOnce()
})
