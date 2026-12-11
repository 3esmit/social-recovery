import { useEffect, useRef, useState } from 'react'
import { AppSessionProvider, ConnectPanel } from './session'
import { GuardianPage } from './guardian/GuardianPage'
import { OwnerSetup } from './owner/setup/OwnerSetup'
import { StatusPage } from './owner/status/StatusPage'
import { OwnerRecovery } from './owner/recover/OwnerRecovery'
import { routePath, useRoute } from './ui/router'

type IconName = 'key' | 'friends' | 'status'
function ActionIcon({ name }: { name: IconName }) {
  return <svg aria-hidden="true" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
    {name === 'key' ? <><path d="M14 4a6 6 0 0 0-7.4 7.5L2.5 16v4h4v-2.5H9V15l2-2a6 6 0 0 0 3-9Z"/><circle cx="13" cy="7.5" r="1"/></> :
      name === 'friends' ? <><circle cx="9" cy="8" r="3.2"/><path d="M2.5 19v-1a6.5 6.5 0 0 1 13 0v1M16 5.4a3.2 3.2 0 0 1 0 6.1M18 14a5 5 0 0 1 3.5 4.8"/></> :
      <><path d="m12 2 8 3v6c0 5-3.4 8.4-8 11-4.6-2.6-8-6-8-11V5z"/><path d="m8 11 3 3 5-5"/></>}
  </svg>
}

function Choice({ href, title, text, icon, accent = false, testId }: {
  href: string; title: string; text: string; icon: IconName; accent?: boolean; testId: string
}) {
  return <a className={'choice-card ' + (accent ? 'guardian-choice' : 'owner-choice')} href={href} data-testid={testId}>
    <span className="choice-icon"><ActionIcon name={icon}/></span>
    <div><h2>{title}</h2><p>{text}</p></div><span className="choice-arrow" aria-hidden="true">↗</span>
  </a>
}

function Landing() {
  return <>
    <section className="landing-hero">
      <div className="hero-copy"><h1>Account recovery</h1>
        <p>Set up a password and choose friends you trust. If you lose your wallet key, they can help you get your account back.</p>
      </div>
      <div className="hero-art" aria-hidden="true">
        <i className="orbit"/><i className="portrait portrait-owner"/><i className="portrait portrait-friend-a"/><i className="portrait portrait-friend-b"/>
      </div>
    </section>
    <nav className="choice-grid" aria-label="Choose how to get started">
      <Choice href="/owner" title="I want to protect or recover my account" text="Set up protection, check its status, or ask your friends for help." icon="key" testId="landing-owner"/>
      <Choice href="/guardian" title="A friend asked me to help" text="Open a request, check it with your friend, and send your approval." icon="friends" accent testId="landing-guardian"/>
    </nav>
  </>
}

function OwnerHome() {
  return <>
    <div className="page-heading"><h1>Your account</h1><p>Choose what you want to do with your smart account.</p></div>
    <nav className="choice-grid owner-actions" aria-label="Account actions">
      <Choice href="/owner/setup" title="Protect my account" text="Choose your friends and save your kit. Activate protection after the waiting period." icon="status" testId="owner-protect"/>
      <Choice href="/owner/recover" title="Recover my account" text="Open your kit, prepare the next one and ask your friends to approve your new wallet." icon="key" accent testId="owner-recover"/>
      <Choice href="/owner/status" title="Check protection" text="See when a change is ready, manage approvals or finish a scheduled recovery." icon="friends" testId="owner-status"/>
    </nav>
  </>
}

const pageTitles: Record<string, string> = {
  '/': 'Account recovery', '/owner': 'Your account', '/owner/setup': 'Protect my account',
  '/owner/status': 'Protection status', '/owner/recover': 'Recover my account', '/guardian': 'Help a friend',
}
function Pages() {
  const route = useRoute()
  const path = routePath(route.split('?')[0])
  const [keepSetup, setKeepSetup] = useState(false)
  const [visitedRecovery, setVisitedRecovery] = useState(false)
  const main = useRef<HTMLElement>(null)
  const lastPath = useRef(path)
  useEffect(() => {
    document.title = (pageTitles[path] ?? 'Page unavailable') + ' · Social Recovery'
    if (lastPath.current !== path) {
      lastPath.current = path
      main.current?.focus({ preventScroll: true })
      window.scrollTo(0, 0)
    }
    if (path === '/owner/recover') setVisitedRecovery(true)
  }, [path])
  const ownerSubpage = path.startsWith('/owner/')
  return <div className="app-shell">
    <a className="skip-link" href="#main-content" onClick={event => {
      event.preventDefault()
      main.current?.focus()
    }}>Skip to content</a>
    <header className="site-header"><div className="header-inner">
      <a className="brand" href="/" aria-label="Social Recovery home"><span className="brand-mark" aria-hidden="true"><ActionIcon name="key"/></span>Social Recovery</a>
      {path !== '/' && <ConnectPanel/>}
    </div></header>
    <main className={'workspace ' + (path === '/' ? 'landing' : 'flow-page')} id="main-content" tabIndex={-1} ref={main}>
      {path !== '/' && <a className="page-back" href={ownerSubpage ? '/owner' : '/'}><span aria-hidden="true">← </span>{ownerSubpage ? 'Your account' : 'Home'}</a>}
      {path === '/' && <Landing/>}
      {path === '/owner' && <OwnerHome/>}
      {(path === '/owner/setup' || keepSetup) && <OwnerSetup active={path === '/owner/setup'} onBackupPendingChange={setKeepSetup}/>}
      {path === '/owner/status' && <StatusPage key={route}/>}
      {(path === '/owner/recover' || visitedRecovery) && <OwnerRecovery active={path === '/owner/recover'}/>}
      {path === '/guardian' && <GuardianPage/>}
      {!Object.hasOwn(pageTitles, path) && <section><h1>Page unavailable</h1><p>This address doesn’t open a recovery page. <a href="/">Return home to get started.</a></p></section>}
    </main>
    <footer className="site-footer"><div className="footer-inner"><span>Unaudited prototype. Use a test account without real funds.</span></div></footer>
  </div>
}

export function App() {
  return <AppSessionProvider><Pages/></AppSessionProvider>
}
