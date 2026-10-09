import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Navigate, NavLink, Route, Routes, useLocation } from 'react-router'
import { AuthGate, ThemePicker } from '@weftotum/ui-web'
import '@weftotum/ui-web/styles.css'
import { HomePage } from './pages/Home'
import { ZonePicker } from './components/ZonePicker'
import { setZonePreference, zone } from './components/zone'
import { api } from './api'
import { SettingsPage } from './pages/Settings'
import { PreferencesProvider } from './components/preferences'
import './api'

function App() {
  // The display zone: changing it re-keys the routes so every time on screen re-renders in it.
  // It is also sent to the server so agents resolve "Friday EOD" in the zone you are in.
  const [z, setZ] = useState(zone())
  useEffect(() => { void api.me.setTimezone(z).catch(() => {}) }, [z])
  // Auto follows the device: notice when it changes (travel) while the app is open
  useEffect(() => {
    const t = setInterval(() => { if (zone() !== z) setZ(zone()) }, 60_000)
    return () => clearInterval(t)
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
    <AuthGate title="Weftotum">
      {({ session, signOut }) => (
        <PreferencesProvider>
        <div className="app">
          <nav className="topbar">
            <h1>Weftotum</h1>
            <NavLink to="/">Tasks</NavLink>
            <NavLink to="/settings">Settings</NavLink>
            <ZonePicker onChange={(pref) => { setZonePreference(pref); setZ(zone()) }} />
            <ThemePicker />
            {signOut && (
              <button onClick={() => void signOut()} title={session?.email ?? undefined}>Sign out</button>
            )}
          </nav>
          <Routes key={z}>
            <Route path="/" element={<HomePage />} />
            <Route path="/settings" element={<div className="shell wide"><SettingsPage /></div>} />
            {/* Old addresses, kept working: bookmarks, and sign-in returns that carry ?connected= */}
            <Route path="/triage" element={<ToSettings section="senders" />} />
            <Route path="/projects" element={<ToSettings section="projects" />} />
            <Route path="/setup" element={<ToSettings section="setup" />} />
          </Routes>
        </div>
        </PreferencesProvider>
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
