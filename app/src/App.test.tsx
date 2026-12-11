// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { App } from './App'

vi.mock('./session', () => ({
  AppSessionProvider: ({ children }: { children: ReactNode }) => children,
  ConnectPanel: () => null,
  useAppSession: () => ({
    backend: null, account: null, walletAddress: null, walletChainId: null,
    chainId: 31337, networkName: 'Local Anvil', canWrite: false,
  }),
}))

beforeEach(() => {
  history.replaceState(null, '', '/')
  vi.stubGlobal('scrollTo', () => {})
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('navigates both roles with real paths and gives keyboard focus to the new page', () => {
  render(<App/>)
  fireEvent.click(screen.getByTestId('landing-owner'))
  expect(location.pathname).toBe('/owner')
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Your account')
  expect(document.activeElement).toBe(screen.getByRole('main'))
  fireEvent.click(screen.getByTestId('owner-status'))
  expect(location.pathname).toBe('/owner/status')
  fireEvent.click(screen.getByRole('link', { name: 'Social Recovery home' }))
  fireEvent.click(screen.getByTestId('landing-guardian'))
  expect(location.pathname).toBe('/guardian')
  expect(screen.getByTestId('guardian-request-input')).toBeDefined()
})

it('skips to the main content without replacing an invitation fragment', () => {
  history.replaceState(null, '', '/guardian#request=invalid')
  render(<App/>)
  fireEvent.click(screen.getByRole('link', { name: 'Skip to content' }))
  expect(document.activeElement).toBe(screen.getByRole('main'))
  expect(location.hash).toBe('#request=invalid')
})
