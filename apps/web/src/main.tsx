import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, NavLink, Route, Routes } from 'react-router'
import { AuthGate, ThemePicker } from '@weftotum/ui-web'
import '@weftotum/ui-web/styles.css'
import { HomePage } from './pages/Home'
import { SetupPage } from './pages/Setup'
import './api'

function App() {
  return (
    <AuthGate title="Weftotum">
      {({ session, signOut }) => (
        <div className="app">
          <nav className="topbar">
            <h1>Weftotum</h1>
            <NavLink to="/">Tasks</NavLink>
            <NavLink to="/setup">Setup</NavLink>
            <ThemePicker />
            {signOut && (
              <button onClick={() => void signOut()} title={session?.email ?? undefined}>Sign out</button>
            )}
          </nav>
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/setup" element={<div className="shell"><SetupPage /></div>} />
          </Routes>
        </div>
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
