import { useEffect, useState } from 'react'
import type { SourceGroup, SourceGrouping } from '@weftotum/schema'
import { api } from '../api'
import { ConnectorIcon } from './ConnectorIcon'
import { GROUPINGS, Segmented } from './Segmented'
import { fmtWhen } from './time'

export type SourceFilter = { label: string; taskIds: string[] } | null

/**
 * Left column: everything the agents have read, grouped by system, by person, or by project.
 * Selecting a group filters the task list; selecting a message opens its conversation in the workspace.
 */
export function SourcesPanel(p: {
  grouping: SourceGrouping
  onGrouping: (g: SourceGrouping) => void
  filter: SourceFilter
  onFilter: (f: SourceFilter) => void
  selectedMessageId: string | null
  onSelectMessage: (id: string) => void
  /** Calendar entries open their meeting task rather than a conversation */
  onSelectTask: (id: string) => void
  version: number
}) {
  const [groups, setGroups] = useState<SourceGroup[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<Record<string, boolean>>({})

  useEffect(() => {
    setGroups(null)
    api.workspace.sources(p.grouping).then(setGroups, (e) => setError(String(e)))
  }, [p.grouping, p.version])

  return (
    <section className="panel" aria-labelledby="sources-heading">
      <header className="panel-head">
        <h2 id="sources-heading">Sources</h2>
        <Segmented label="Group sources by" value={p.grouping} options={GROUPINGS} onChange={p.onGrouping} />
      </header>
      <div className="panel-body">
        {error && <p className="muted alert" role="alert">{error}</p>}
        {groups === null && !error && <p className="muted">Loading…</p>}
        {groups?.length === 0 && <p className="muted">Nothing read yet. Connect a source on the Setup page and press Sync now.</p>}
        {p.grouping === 'system' && groups ? (
          <ul className="groups">
            {byAccount(groups).map(({ account, items }) => {
              const taskIds = [...new Set(items.flatMap((g) => g.taskIds))]
              const label = account ?? 'Other'
              const active = p.filter?.label === label
              const expanded = open[`acct:${label}`] ?? true
              return (
                <li key={label} className={`group account${active ? ' active' : ''}`}>
                  <div className="group-head">
                    <button className="disclose" aria-expanded={expanded} aria-label={`${expanded ? 'Collapse' : 'Expand'} ${label}`} onClick={() => setOpen({ ...open, [`acct:${label}`]: !expanded })}>
                      {expanded ? '▾' : '▸'}
                    </button>
                    <button className="group-name" aria-pressed={active} onClick={() => p.onFilter(active ? null : { label, taskIds })}>
                      <span className="truncate strong">{label}</span>
                    </button>
                    {taskIds.length > 0 && <span className="counts"><span className="pill small" title={`${taskIds.length} open tasks`}>{taskIds.length}</span></span>}
                  </div>
                  {expanded && <ul className="groups nested">{items.map((g) => <Group key={g.key} g={g} {...{ p, open, setOpen }} chipLabel={`${label} · ${g.label}`} />)}</ul>}
                </li>
              )
            })}
          </ul>
        ) : (
          <ul className="groups">{groups?.map((g) => <Group key={g.key} g={g} {...{ p, open, setOpen }} chipLabel={g.label} />)}</ul>
        )}
      </div>
    </section>
  )
}

/** Buckets system groups under their connected account, keeping the order they arrived in. */
function byAccount(groups: SourceGroup[]) {
  const out: { account: string | null; items: SourceGroup[] }[] = []
  for (const g of groups) {
    const a = g.account ?? null
    const bucket = out.find((b) => b.account === a)
    if (bucket) bucket.items.push(g)
    else out.push({ account: a, items: [g] })
  }
  return out
}

type PanelProps = Parameters<typeof SourcesPanel>[0]

function Group({ g, p, open, setOpen, chipLabel }: { g: SourceGroup; p: PanelProps; open: Record<string, boolean>; setOpen: (o: Record<string, boolean>) => void; chipLabel: string }) {
  const expanded = open[g.key] ?? false
  const active = p.filter?.label === chipLabel
  return (
    <li className={`group${active ? ' active' : ''}`}>
      <div className="group-head">
        <button className="disclose" aria-expanded={expanded} aria-label={`${expanded ? 'Collapse' : 'Expand'} ${g.label}`} onClick={() => setOpen({ ...open, [g.key]: !expanded })}>
          {expanded ? '▾' : '▸'}
        </button>
        {g.slug && <ConnectorIcon slug={g.slug} size="sm" />}
        <button className="group-name" aria-pressed={active} onClick={() => p.onFilter(active ? null : { label: chipLabel, taskIds: g.taskIds })}>
          <span className="truncate">{g.label}</span>
          {g.sublabel && <span className="muted truncate small">{g.sublabel}</span>}
        </button>
        <span className="counts" title={`${g.messages.length} items, ${g.taskIds.length} open tasks`}>
          {g.messages.length}
          {g.taskIds.length > 0 && <span className="pill small">{g.taskIds.length}</span>}
        </span>
      </div>
      {expanded && (
        <ul className="messages">
          {g.messages.map((m) => (
            <li key={m.id}>
              <button
                className={`message${p.selectedMessageId === m.id ? ' selected' : ''}`}
                onClick={() => (m.kind === 'event' ? (m.taskIds[0] ? p.onSelectTask(m.taskIds[0]) : m.url && window.open(m.url, '_blank', 'noopener')) : p.onSelectMessage(m.id))}
              >
                <span className="row between">
                  <span className="truncate strong">{m.title}</span>
                  <span className="muted small nowrap">{fmtWhen(m.observedAt)}</span>
                </span>
                {m.kind !== 'event' && <span className="muted small truncate">{m.from ?? m.system.label}</span>}
                {m.snippet && <span className="small clamp2">{m.snippet}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </li>
  )
}
