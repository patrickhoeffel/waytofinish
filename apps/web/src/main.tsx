import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, NavLink, Route, Routes } from 'react-router'
import { TasksPage } from './pages/Tasks'
import { SetupPage } from './pages/Setup'
import './styles.css'

function App() {
  return (
    <div className="shell">
      <nav>
        <h1>Weftotum</h1>
        <NavLink to="/">Tasks</NavLink>
        <NavLink to="/setup">Setup</NavLink>
      </nav>
      <Routes>
        <Route path="/" element={<TasksPage />} />
        <Route path="/setup" element={<SetupPage />} />
      </Routes>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
)
