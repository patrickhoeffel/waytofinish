import { useEffect, useState, type FormEvent } from 'react'
import type { ProjectView } from '@weftotum/schema'
import { ApiError } from '@weftotum/ui-core'
import { api } from '../api'
import { SWATCHES } from '../components/swatches'
import { usePreferences } from '../components/preferences'

export const projectErr = (e: unknown) => {
  if (e instanceof ApiError) {
    const body = e.message.replace(/^API \d+: /, '')
    try { return (JSON.parse(body) as { error?: string }).error ?? body } catch { return body }
  }
  return e instanceof Error ? e.message : String(e)
}

/**
 * Projects you define: a name, what belongs in it (the agents read this when filing tasks) and a colour.
 * Below them, projects agents started on their own, to keep, merge into one of yours, or delete.
 */
export function ProjectsPage() {
  const [projects, setProjects] = useState<ProjectView[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = () => api.projects.list().then(setProjects, (e) => { setProjects([]); setError(projectErr(e)) })
  useEffect(() => { void load() }, [])
  const mine = projects?.filter((p) => p.definedBy === 'user') ?? []
  const agents = projects?.filter((p) => p.definedBy === 'agent') ?? []
  const onError = (e: unknown) => setError(projectErr(e))
  return (
    <div className="projects-page">
      <h2 id="projects-heading">Projects</h2>
      <p className="muted small">
        The projects, clients, deals and teams your tasks belong to. Describe what belongs in each and the agents follow it when they file
        new tasks from mail, chat and meeting notes. You can also put any task in a project from its Edit form.
      </p>
      {error && <p className="alert small" role="alert">{error}</p>}
      <NewProjectForm onCreated={() => { setError(null); void load() }} onError={onError} />

      <h3>Your projects</h3>
      <ul className="project-list">
        {mine.map((p) => <ProjectRow key={p.id} p={p} all={projects ?? []} onChanged={load} onError={onError} />)}
        {projects && mine.length === 0 && <li className="muted small">None yet. Add one above.</li>}
        {!projects && <li className="muted small">Loading…</li>}
      </ul>

      {agents.length > 0 && (
        <>
          <h3>Started by agents</h3>
          <p className="muted small">
            Projects an agent named when nothing of yours fitted. Keep one to make it yours, merge it into one of yours, or delete it (its tasks stay).
            To stop agents starting projects, turn off <em>Let agents start projects</em> in Settings.
          </p>
          <ul className="project-list">
            {agents.map((p) => <ProjectRow key={p.id} p={p} all={projects ?? []} onChanged={load} onError={onError} />)}
          </ul>
        </>
      )}
    </div>
  )
}

export function NewProjectForm({ onCreated, onError, compact = false }: { onCreated: () => void; onError: (e: unknown) => void; compact?: boolean }) {
  const [name, setName] = useState('')
  const [desc, setDesc] = useState('')
  const [busy, setBusy] = useState(false)
  const create = async () => {
    if (!name.trim() || busy) return
    setBusy(true)
    try { await api.projects.create({ name: name.trim(), description: desc.trim() || null }); setName(''); setDesc(''); onCreated() }
    catch (e) { onError(e) }
    finally { setBusy(false) }
  }
  const nameInput = <input aria-label="New project name" placeholder="New project" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
  const descInput = <input aria-label="What belongs in this project" placeholder="What belongs here? e.g. HHLM board: agendas, Cyndy's monthly reports, minutes, votes" maxLength={500} value={desc} onChange={(e) => setDesc(e.target.value)} />
  const button = <button type="submit" disabled={!name.trim() || busy}>Add project</button>
  const submit = (e: FormEvent) => { e.preventDefault(); void create() }
  // Full page: name, description and button side by side, like the tag form; Sources: stacked
  if (!compact) return <form className="new-tag-form" onSubmit={submit}>{nameInput}{descInput}{button}</form>
  return (
    <form className="new-project-compact" onSubmit={submit}>
      <div className="row">{nameInput}{button}</div>
      {name.trim() && descInput}
    </form>
  )
}

function ProjectRow({ p, all, onChanged, onError }: { p: ProjectView; all: ProjectView[]; onChanged: () => void; onError: (e: unknown) => void }) {
  const { prefs } = usePreferences()
  const [name, setName] = useState(p.name)
  const [desc, setDesc] = useState(p.description ?? '')
  const [confirm, setConfirm] = useState(false)
  const [into, setInto] = useState('')
  useEffect(() => { setName(p.name); setDesc(p.description ?? '') }, [p.name, p.description])
  const save = (patch: Parameters<typeof api.projects.update>[1]) => api.projects.update(p.id, patch).then(onChanged, (e) => { setName(p.name); onError(e) })
  const remove = () => api.projects.remove(p.id).then(onChanged, onError)
  const targets = all.filter((x) => x.id !== p.id && x.definedBy === 'user')
  const agent = p.definedBy === 'agent'
  return (
    <li className={`project-row${agent ? ' suggested' : ''}`} style={p.color ? { borderLeftColor: p.color } : undefined}>
      <input className="project-name" aria-label={`Rename ${p.name}`} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name.trim() !== p.name && void save({ name: name.trim() })} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
      <span className="swatches" role="radiogroup" aria-label={`Colour for ${p.name}`}>
        {SWATCHES.map((c) => (
          <button key={c.name} type="button" role="radio" aria-checked={p.color === c.value} aria-label={c.name} className={`swatch${p.color === c.value ? ' on' : ''}`} style={{ background: c.value }} onClick={() => void save({ color: c.value })} />
        ))}
      </span>
      <span className="small muted">{p.openTasks} open{p.doneTasks ? ` · ${p.doneTasks} done` : ''}</span>
      <span className="row wrap project-actions">
        {agent && <button type="button" onClick={() => void save({ keep: true })}>Keep</button>}
        {targets.length > 0 && (
          <span className="row">
            <select aria-label={`Merge ${p.name} into`} value={into} onChange={(e) => setInto(e.target.value)}>
              <option value="">Merge into…</option>
              {targets.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
            {into && <button type="button" onClick={() => void api.projects.merge(p.id, into).then(onChanged, onError)}>Merge</button>}
          </span>
        )}
        {confirm
          ? <span className="row"><span className="small">Delete {p.name}? Its tasks stay.</span><button type="button" onClick={() => setConfirm(false)}>Cancel</button><button type="button" className="danger-outline" onClick={() => void remove()}>Delete project</button></span>
          : <button type="button" className="danger-outline" aria-label={`Delete ${p.name}`} onClick={() => (prefs.confirmDelete ? setConfirm(true) : void remove())}>Delete</button>}
      </span>
      <input
        className="project-desc"
        aria-label={`What belongs in ${p.name}`}
        placeholder={agent ? 'What belongs here? Describe it to keep it as yours.' : 'What belongs here? The agents read this.'}
        maxLength={500}
        value={desc}
        onChange={(e) => setDesc(e.target.value)}
        onBlur={() => { if (desc.trim() !== (p.description ?? '')) void save({ description: desc.trim() || null }) }}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
      />
    </li>
  )
}
