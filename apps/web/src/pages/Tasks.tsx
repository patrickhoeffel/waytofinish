import { useEffect, useState, type FormEvent } from 'react'
import type { CommitmentView } from '@weftotum/schema'
import { api } from '../api'

/** The center of the app. Proposed items (from agents) sit above the open list awaiting a decision. */
export function TasksPage() {
  const [items, setItems] = useState<CommitmentView[] | null>(null)
  const [title, setTitle] = useState('')
  const [error, setError] = useState<string | null>(null)

  const load = () => api.commitments.list().then(setItems).catch((e) => setError(String(e)))
  useEffect(() => { void load() }, [])

  async function add(e: FormEvent) {
    e.preventDefault()
    if (!title.trim()) return
    await api.commitments.create({ title: title.trim(), priority: 0 })
    setTitle('')
    await load()
  }

  const proposed = items?.filter((i) => i.status === 'proposed') ?? []
  const open = items?.filter((i) => i.status !== 'proposed') ?? []

  return (
    <section aria-labelledby="tasks-heading">
      <h2 id="tasks-heading">Commitments</h2>
      <form onSubmit={add} className="row card">
        <input aria-label="New commitment" placeholder="What needs doing?" value={title} onChange={(e) => setTitle(e.target.value)} style={{ flex: 1 }} />
        <button className="primary" type="submit">Add</button>
      </form>
      {error && <p className="muted" role="alert">{error}</p>}
      {items === null && !error && <p className="muted">Loading…</p>}
      {proposed.length > 0 && (
        <>
          <h3>Proposed by your agents</h3>
          <ul>{proposed.map((c) => <Item key={c.id} c={c} onChange={load} />)}</ul>
        </>
      )}
      <ul>{open.map((c) => <Item key={c.id} c={c} onChange={load} />)}</ul>
      {items?.length === 0 && <p className="muted">Nothing woven yet. Connect a source on the Setup page, or add something above.</p>}
    </section>
  )
}

function Item({ c, onChange }: { c: CommitmentView; onChange: () => void }) {
  const set = (status: CommitmentView['status']) => api.commitments.update(c.id, { status }).then(onChange)
  return (
    <li className={`card row${c.status === 'proposed' ? ' proposed' : ''}`}>
      <div style={{ flex: 1 }}>
        <div>{c.title}</div>
        <div className="muted">
          {c.dueAt ? `due ${new Date(c.dueAt).toLocaleString()}` : 'no date'} · {c.status.replace('_', ' ')}
        </div>
      </div>
      {c.status === 'proposed' ? (
        <>
          <button onClick={() => set('open')}>Accept</button>
          <button onClick={() => set('dropped')}>Dismiss</button>
        </>
      ) : (
        c.status !== 'done' && <button onClick={() => set('done')}>Done</button>
      )}
    </li>
  )
}
