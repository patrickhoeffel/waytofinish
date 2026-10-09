import { useState } from 'react'
import { usePreferences } from '../components/preferences'

/** Personal preferences. Saved to your account as soon as you change them. */
export function SettingsPage() {
  const { prefs, loaded, set } = usePreferences()
  const [error, setError] = useState<string | null>(null)
  const change = (patch: Parameters<typeof set>[0]) => { setError(null); set(patch).catch((e) => setError(e instanceof Error ? e.message : String(e))) }
  return (
    <div className="settings">
      <h2>Settings</h2>
      <p className="muted small">Saved to your account, so they apply on every device.</p>
      {error && <p className="alert small" role="alert">Could not save: {error}</p>}

      <section className="card" aria-labelledby="settings-tasks">
        <h3 id="settings-tasks">Tasks</h3>
        <label className="pref">
          <input type="checkbox" role="switch" checked={prefs.confirmDelete} disabled={!loaded} onChange={(e) => change({ confirmDelete: e.target.checked })} />
          <span className="pref-text">
            <span className="strong">Confirm before deleting</span>
            <span className="muted small">Ask before a task is deleted. When off, the trash button deletes right away, and deletes can’t be undone. Deleting a meeting also deletes its prep and follow-ups.</span>
          </span>
        </label>
      </section>

      <section className="card" aria-labelledby="settings-projects">
        <h3 id="settings-projects">Projects</h3>
        <label className="pref">
          <input type="checkbox" role="switch" checked={prefs.agentProjects} disabled={!loaded} onChange={(e) => change({ agentProjects: e.target.checked })} />
          <span className="pref-text">
            <span className="strong">Let agents start projects</span>
            <span className="muted small">When a new task fits none of your projects, an agent may start one for it, listed under Started by agents on the Projects page. When off, agents only file tasks into projects that already exist.</span>
          </span>
        </label>
      </section>
    </div>
  )
}
