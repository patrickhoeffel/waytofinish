import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, NavLink, Route, Routes } from 'react-router'
import { AuthGate, ThemePicker } from '@weftotum/ui-web'
import '@weftotum/ui-web/styles.css'
import { HomePage } from './pages/Home'
import { TriagePage } from './pages/Triage'
import { ZonePicker } from './components/ZonePicker'
import { setZonePreference, zone } from './components/zone'
import { api } from './api'
import { SetupPage } from './pages/Setup'
import { SettingsPage } from './pages/Settings'
import { ProjectsPage } from './pages/Projects'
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
  return (
    <AuthGate title="Weftotum">
      {({ session, signOut }) => (
        <PreferencesProvider>
        <div className="app">
          <nav className="topbar">
            <h1>Weftotum</h1>
            <NavLink to="/">Tasks</NavLink>
            <NavLink to="/triage">Senders</NavLink>
            <NavLink to="/projects">Projects</NavLink>
            <NavLink to="/setup">Setup</NavLink>
            <NavLink to="/settings">Settings</NavLink>
            <ZonePicker onChange={(pref) => { setZonePreference(pref); setZ(zone()) }} />
            <ThemePicker />
            {signOut && (
              <button onClick={() => void signOut()} title={session?.email ?? undefined}>Sign out</button>
            )}
          </nav>
          <Routes key={z}>
            <Route path="/" element={<HomePage />} />
            <Route path="/triage" element={<div className="shell"><TriagePage /></div>} />
            <Route path="/setup" element={<div className="shell"><SetupPage /></div>} />
            <Route path="/projects" element={<div className="shell"><ProjectsPage /></div>} />
            <Route path="/settings" element={<div className="shell"><SettingsPage /></div>} />
          </Routes>
        </div>
        </PreferencesProvider>
      )}
    </AuthGate>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
)
