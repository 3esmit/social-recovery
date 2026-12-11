// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { toHex } from 'viem'
import { CollectApprovals, type CollectionRow } from './CollectApprovals'

afterEach(cleanup)

const rows: CollectionRow[] = [
  {address: toHex(1,{size:20}), weight:3, label:'Alice', invitation:'http://localhost/guardian#request=alice', received:true, selected:true},
  {address: toHex(2,{size:20}), weight:5, label:'Carol', invitation:'http://localhost/guardian#request=carol', received:false, selected:false},
]
const props = {
  rows, threshold:8, newOwner:toHex(7,{size:20}), busy:false, canWrite:true, confirming:false, stale:false, validUntil:123456,
  onSelect:vi.fn(), onImport:vi.fn(), onSchedule:vi.fn(),
}

it('shows private per-friend invitations and the actual weighted quorum', () => {
  render(<CollectApprovals {...props}/>)
  expect(screen.getByTestId('approval-points').textContent).toBe('3 of 8 points')
  expect(screen.getByText('Waiting for at least 1 more approval.')).toBeDefined()
  expect(screen.getByTestId('schedule-recovery').hasAttribute('disabled')).toBe(true)
  expect(screen.getByTestId('friend-approval-0').textContent).toContain('Alice 0x')
  expect(screen.getByTestId('friend-invite-1').getAttribute('aria-label')).toBe('Copy invitation for Carol')
})

it('enables scheduling only for a current quorum on the correct network', () => {
  const ready = rows.map(row => ({...row, received:true, selected:true}))
  const {rerender} = render(<CollectApprovals {...props} rows={ready}/>)
  fireEvent.click(screen.getByTestId('schedule-recovery'))
  expect(props.onSchedule).toHaveBeenCalledOnce()
  rerender(<CollectApprovals {...props} rows={ready} canWrite={false}/>)
  expect(screen.getByTestId('schedule-recovery').hasAttribute('disabled')).toBe(true)
  rerender(<CollectApprovals {...props} rows={ready} stale/>)
  expect(screen.getByRole('alert').textContent).toContain('no longer current')
  expect(screen.getByTestId('schedule-recovery').hasAttribute('disabled')).toBe(true)
})

it('lets the requester narrow the public signer group to sixteen or fewer', () => {
  const many = Array.from({length:17}, (_,i) => ({
    ...rows[0], address:toHex(i+1,{size:20}), label:`Friend ${i+1}`,
  }))
  render(<CollectApprovals {...props} rows={many}/>)
  expect(screen.getByText('Choose up to 16 friends whose points reach the threshold.')).toBeDefined()
  expect(screen.getByTestId('schedule-recovery').hasAttribute('disabled')).toBe(true)
  fireEvent.click(screen.getAllByRole('checkbox')[0])
  expect(props.onSelect).toHaveBeenCalledWith(0,false)
})
