import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Navigate, NavLink, Route, Routes, useLocation } from 'react-router'
import { AuthGate } from '@weftotum/ui-web'
import { APP_NAME } from '@weftotum/ui-core'
import '@weftotum/ui-web/styles.css'
import { HomePage } from './pages/Home'
import { zone } from './components/zone'
import { AccountProvider, ZONE_CHANGED } from './components/account'
import { AvatarMenu } from './components/AvatarMenu'
import { SyncButton } from './components/SyncButton'
import { api } from './api'
import { SettingsPage } from './pages/Settings'
import { PreferencesProvider } from './components/preferences'
import './api'

document.title = APP_NAME

function App() {
  // The display zone: changing it re-keys the routes so every time on screen re-renders in it.
  // It is also sent to the server so agents resolve "Friday EOD" in the zone you are in.
  const [z, setZ] = useState(zone())
  useEffect(() => { void api.me.setTimezone(z).catch(() => {}) }, [z])
  // Auto follows the device: notice when it changes (travel) while the app is open
  useEffect(() => {
    const t = setInterval(() => { if (zone() !== z) setZ(zone()) }, 60_000)
    // Settings › Preferences › Display changes the zone
    const changed = () => setZ(zone())
    window.addEventListener(ZONE_CHANGED, changed)
    return () => { clearInterval(t); window.removeEventListener(ZONE_CHANGED, changed) }
  }, [z])
  // The top bar wraps on narrow screens; sticky things below it (the Settings nav) need its height
  useEffect(() => {
    const bar = document.querySelector<HTMLElement>('.app > nav.topbar')
    if (!bar) return
    const set = () => document.documentElement.style.setProperty('--topbar-h', `${bar.offsetHeight}px`)
    set()
    const ro = new ResizeObserver(set)
    ro.observe(bar)
    return () => ro.disconnect()
  })
  return (
    <AuthGate title={APP_NAME} check={() => api.me.get()}>
      {({ signOut }) => (
        <AccountProvider signOut={signOut}>
        <PreferencesProvider>
        <div className="app">
          <nav className="topbar">
            <h1 className="brand"><img className="brand-logo" src={`${import.meta.env.BASE_URL}logo.png`} alt="" width={30} height={26} /><span className="brand-name">{APP_NAME}</span></h1>
            <SyncButton />
            <NavLink to="/" end>Tasks</NavLink>
            <NavLink to="/settings">Settings</NavLink>
            <AvatarMenu />
          </nav>
          <Routes key={z}>
            <Route path="/" element={<HomePage />} />
            {/* The Focus prototype is retired: its lanes became the to-do list */}
            <Route path="/focus" element={<Navigate replace to="/" />} />
            <Route path="/settings" element={<div className="shell wide"><SettingsPage /></div>} />
            {/* Old addresses, kept working: bookmarks, and sign-in returns that carry ?connected= */}
            <Route path="/triage" element={<ToSettings section="senders" />} />
            <Route path="/projects" element={<ToSettings section="projects" />} />
            <Route path="/setup" element={<ToSettings section="setup" />} />
          </Routes>
        </div>
        </PreferencesProvider>
        </AccountProvider>
      )}
    </AuthGate>
  )
}

/** Redirects an old page to its Settings section, keeping the query (and /triage#tags) */
function ToSettings({ section }: { section: string }) {
  const { search, hash } = useLocation()
  const target = section === 'senders' && hash === '#tags' ? 'tags' : section
  return <Navigate replace to={`/settings${search}#${target}`} />
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
)
