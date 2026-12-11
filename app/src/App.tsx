import { useEffect, useRef, useState } from 'react'
import { AppSessionProvider, ConnectPanel } from './session'
import { GuardianPage } from './guardian/GuardianPage'
import { OwnerSetup } from './owner/setup/OwnerSetup'
import { StatusPage } from './owner/status/StatusPage'
import { OwnerRecovery } from './owner/recover/OwnerRecovery'
import { routePath, useRoute } from './ui/router'
import { Icon, type IconName } from './ui/Icon'
import heroIllustration from './assets/hero-illustration.jpg'

function Choice({ href, title, text, icon, testId }: {
  href: string; title: string; text: string; icon: IconName; testId: string
}) {
  return <a className="choice-card" href={href} data-testid={testId}>
    <span className="choice-icon"><Icon name={icon} size={44}/></span>
    <div><h2>{title}</h2><p>{text}</p></div>
  </a>
}

function Landing() {
  return <>
    <section className="landing-hero">
      <div className="hero-copy">
        <p className="hero-eyebrow">Social Recovery</p>
        <h1>Keep your wallet safe with the people you trust.</h1>
        <p>Protect your account with a password and a circle of trusted friends. If you lose your key, they can help you recover access without ever seeing your funds.</p>
        <div className="actions">
          <a className="button-link" href="#get-started">Get started</a>
          <a className="button-link text-button" href="#how-recovery-works" onClick={() => {
            const details = document.querySelector<HTMLDetailsElement>('#how-recovery-works')
            if (details) details.open = true
          }}>How recovery works <Icon name="arrow"/></a>
        </div>
        <ul className="hero-benefits">
          <li><Icon name="check" size={12}/> Non-custodial</li>
          <li><Icon name="check" size={12}/> Encrypted backups</li>
          <li><Icon name="check" size={12}/> Proofs run on your device</li>
        </ul>
      </div>
      <img className="hero-art" src={heroIllustration} width="396" height="396" alt="A person holding a wallet and key, surrounded by four trusted friends."/>
    </section>
    <nav id="get-started" className="choice-grid" aria-label="Choose how to get started">
      <Choice href="/owner" title="I want to protect or recover my account" text="Set up trusted guardians or start recovering a lost wallet." icon="shield" testId="landing-owner"/>
      <Choice href="/guardian" title="A friend asked me to help" text="Review a recovery request and share your approval safely." icon="friends" testId="landing-guardian"/>
    </nav>
    <details className="disclosure" id="how-recovery-works">
      <summary>How recovery works</summary>
      <p>Choose trusted friends and save your encrypted kit and receipt. To recover, open both with your password and ask your friends to verify your new wallet and sign. After the waiting period, the new wallet can take control.</p>
    </details>
  </>
}

function OwnerHome() {
  return <>
    <div className="page-heading"><h1>Your account</h1><p>Choose what you want to do with your smart account.</p></div>
    <nav className="choice-grid owner-actions" aria-label="Account actions">
      <Choice href="/owner/setup" title="Protect my account" text="Choose your friends and save your kit. Activate protection after the waiting period." icon="shield" testId="owner-protect"/>
      <Choice href="/owner/recover" title="Recover my account" text="Open your kit, prepare the next one and ask your friends to approve your new wallet." icon="key" testId="owner-recover"/>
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
      <a className="brand" href="/" aria-label="Social Recovery home"><span className="brand-mark" aria-hidden="true"><Icon name="brand" size={24}/></span>Social Recovery</a>
      <ConnectPanel/>
    </div></header>
    <main className={'workspace ' + (path === '/' ? 'landing' : 'flow-page')} id="main-content" tabIndex={-1} ref={main}>
      {path !== '/' && <a className="page-back" href={ownerSubpage ? '/owner' : '/'}><Icon name="back"/>{ownerSubpage ? 'Your account' : 'Home'}</a>}
      {path === '/' && <Landing/>}
      {path === '/owner' && <OwnerHome/>}
      {(path === '/owner/setup' || keepSetup) && <OwnerSetup active={path === '/owner/setup'} onBackupPendingChange={setKeepSetup}/>}
      {path === '/owner/status' && <StatusPage key={route}/>}
      {(path === '/owner/recover' || visitedRecovery) && <OwnerRecovery active={path === '/owner/recover'}/>}
      {path === '/guardian' && <GuardianPage/>}
      {!Object.hasOwn(pageTitles, path) && <section className="card state-card"><span className="state-icon"><Icon name="key" size={32}/></span>
        <h1>Page unavailable</h1><p>This address doesn’t open a recovery page. If a friend sent you the link, ask them for a fresh invitation.</p>
        <a href="/" className="button-link secondary">Return home to get started.</a>
      </section>}
    </main>
    <footer className="site-footer"><div className="footer-inner"><div><strong>Social Recovery</strong><p>Unaudited prototype. Use a test account without real funds.</p></div></div></footer>
  </div>
}

export function App() {
  return <AppSessionProvider><Pages/></AppSessionProvider>
}
