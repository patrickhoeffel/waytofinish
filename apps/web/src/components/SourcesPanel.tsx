import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { SourceGroup, SourceGrouping, Tier } from '@weftotum/schema'
import { Link } from 'react-router'
import { api } from '../api'
import { NewProjectForm, projectErr } from '../pages/Projects'
import { ConnectorIcon } from './ConnectorIcon'
import { Icon } from './Icon'
import { SOURCE_GROUPINGS, Segmented } from './Segmented'
import { fmtWhen } from './time'
import { ImportanceMarker, MessageTriageMenu, TagChips, TierSwitch, tierLabel } from './TriageControls'

/** A source picked in the left column: the to-do list shows only items from its messages and tasks */
export type SourceFilter = { label: string; taskIds: string[]; messageIds: string[] } | null

type PanelProps = {
  grouping: SourceGrouping
  onGrouping: (g: SourceGrouping) => void
  filter: SourceFilter
  onFilter: (f: SourceFilter) => void
  selectedMessageId: string | null
  onSelectMessage: (id: string) => void
  /** Attach a follow-up task to a message (opens it in the workspace with the form open) */
  onAddTask?: (id: string) => void
  /** Calendar entries open their meeting task rather than a conversation */
  onSelectTask: (id: string) => void
  version: number
  /** On a Taskboard: only these messages and tasks (the board's lens); null shows everything */
  lens?: { messageIds: string[]; taskIds: string[] } | null
  /** Shown above the groups: the Taskboard switcher */
  header?: ReactNode
}

/** The board's lens over the groups: their messages and tasks narrowed, empty groups dropped */
function applyLens(groups: SourceGroup[], lens: { messageIds: string[]; taskIds: string[] }): SourceGroup[] {
  const mids = new Set(lens.messageIds), tids = new Set(lens.taskIds)
  const narrowed = groups.map((g) => ({ ...g, messages: g.messages.filter((m) => mids.has(m.id) || m.taskIds.some((t) => tids.has(t))), taskIds: g.taskIds.filter((t) => tids.has(t)) }))
  const keep = new Set(narrowed.filter((g) => g.messages.length || g.taskIds.length).map((g) => g.key))
  for (const g of narrowed) if (keep.has(g.key) && g.parent) keep.add(g.parent)
  return narrowed.filter((g) => keep.has(g.key))
}

/** Every message id under a group, its sub-groups included */
const messageIdsOf = (g: SourceGroup, all: SourceGroup[]): string[] => [...g.messages.map((m) => m.id), ...all.filter((c) => c.parent === g.key).flatMap((c) => messageIdsOf(c, all))]

/**
 * Left column: everything the agents have read, grouped by system (account > system > Chat channel),
 * by person (tiered: important first, ignored senders tucked away), by project, or by tag.
 * Selecting a group filters the task list; selecting a message opens its conversation.
 */
export function SourcesPanel(p: PanelProps) {
  const [groups, setGroups] = useState<SourceGroup[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    setError(null)
    api.workspace.sources(p.grouping).then(setGroups, (e) => setError(String(e)))
  }, [p.grouping, p.version, refresh])
  useEffect(() => setGroups(null), [p.grouping])

  const shown = useMemo(() => (groups && p.lens ? applyLens(groups, p.lens) : groups), [groups, p.lens])
  const ctx: Ctx = { p, open, setOpen, reload: () => setRefresh((n) => n + 1), all: shown ?? [] }
  const top = (shown ?? []).filter((g) => !g.parent)

  return (
    <section className="panel" aria-labelledby="sources-heading">
      <header className="panel-head">
        <h2 id="sources-heading">Sources</h2>
        <Segmented label="Group sources by" value={p.grouping} options={SOURCE_GROUPINGS} onChange={p.onGrouping} />
      </header>
      <div className="panel-body">
        {p.header}
        {error && <p className="muted alert" role="alert">{error}</p>}
        {groups === null && !error && <p className="muted">Loading…</p>}
        {groups?.length === 0 && <p className="muted">Nothing read yet. Connect a source on the Setup page and press Sync now.</p>}

        {p.grouping === 'system' && groups && (
          <ul className="groups">
            {byAccount(top).map(({ account, items }) => {
              const taskIds = [...new Set(items.flatMap((g) => g.taskIds))]
              const messageIds = [...new Set(items.flatMap((g) => messageIdsOf(g, ctx.all)))]
              const label = account ?? 'Other'
              const active = p.filter?.label === label
              const expanded = open[`acct:${label}`] ?? true
              return (
                <li key={label} className={`group account${active ? ' active' : ''}`}>
                  <div className="group-head">
                    <Disclose expanded={expanded} label={label} onToggle={() => setOpen({ ...open, [`acct:${label}`]: !expanded })} />
                    <button className="group-name" aria-pressed={active} onClick={() => p.onFilter(active ? null : { label, taskIds, messageIds })}>
                      <span className="truncate strong">{label}</span>
                    </button>
                    {taskIds.length > 0 && <span className="counts"><span className="pill small" title={`${taskIds.length} open tasks`}>{taskIds.length}</span></span>}
                  </div>
                  {expanded && <ul className="groups nested">{items.map((g) => <Group key={g.key} g={g} ctx={ctx} chipLabel={`${label} · ${g.label}`} />)}</ul>}
                </li>
              )
            })}
          </ul>
        )}

        {p.grouping === 'sender' && groups && <PeopleGroups groups={top} ctx={ctx} />}

        {(p.grouping === 'project' || p.grouping === 'tag') && groups && (
          <ul className="groups">{top.map((g) => <Group key={g.key} g={g} ctx={ctx} chipLabel={g.label} />)}</ul>
        )}
        {p.grouping === 'tag' && groups && <NewTag onCreated={ctx.reload} />}
        {p.grouping === 'project' && groups && <NewProject onCreated={ctx.reload} />}
      </div>
    </section>
  )
}

type Ctx = { p: PanelProps; open: Record<string, boolean>; setOpen: (o: Record<string, boolean>) => void; reload: () => void; all: SourceGroup[] }

/** People: tiered. Ignored senders collapse into one section at the end. */
function PeopleGroups({ groups, ctx }: { groups: SourceGroup[]; ctx: Ctx }) {
  const kept = groups.filter((g) => g.tier !== 'ignore')
  const ignored = groups.filter((g) => g.tier === 'ignore')
  const showIgnored = ctx.open['ignored'] ?? false
  return (
    <>
      <ul className="groups">{kept.map((g) => <Group key={g.key} g={g} ctx={ctx} chipLabel={g.label} person />)}</ul>
      {ignored.length > 0 && (
        <div className="ignored-section">
          <button className="section-toggle" aria-expanded={showIgnored} onClick={() => ctx.setOpen({ ...ctx.open, ignored: !showIgnored })}>
            {showIgnored ? '▾' : '▸'} Ignored senders <span className="pill small">{ignored.length}</span>
          </button>
          {showIgnored && <ul className="groups dimmed">{ignored.map((g) => <Group key={g.key} g={g} ctx={ctx} chipLabel={g.label} person />)}</ul>}
        </div>
      )}
    </>
  )
}

function Disclose({ expanded, label, onToggle }: { expanded: boolean; label: string; onToggle: () => void }) {
  return (
    <button className="disclose" aria-expanded={expanded} aria-label={`${expanded ? 'Collapse' : 'Expand'} ${label}`} onClick={onToggle}>
      {expanded ? '▾' : '▸'}
    </button>
  )
}

function Group({ g, ctx, chipLabel, person = false }: { g: SourceGroup; ctx: Ctx; chipLabel: string; person?: boolean }) {
  const { p, open, setOpen } = ctx
  const kids = ctx.all.filter((c) => c.parent === g.key)
  const expanded = open[g.key] ?? false
  const active = p.filter?.label === chipLabel
  const items = g.messages.length + kids.reduce((n, k) => n + k.messages.length, 0)
  const setTier = (t: Tier) => {
    const id = g.key.startsWith('sender:') ? g.key.slice('sender:'.length) : null
    if (id) void api.triage.setSenderTier(id, t).then(ctx.reload, () => {})
  }
  return (
    <li className={`group${active ? ' active' : ''}${g.tier === 'ignore' ? ' ignored' : ''}`}>
      <div className="group-head">
        <Disclose expanded={expanded} label={g.label} onToggle={() => setOpen({ ...open, [g.key]: !expanded })} />
        {g.slug && <ConnectorIcon slug={g.slug} size="sm" />}
        <button className="group-name" aria-pressed={active} onClick={() => p.onFilter(active ? null : { label: chipLabel, taskIds: [...g.taskIds, ...kids.flatMap((k) => k.taskIds)], messageIds: messageIdsOf(g, ctx.all) })}>
          <span className="truncate">{g.label}</span>
          {g.sublabel && <span className="muted truncate small">{g.sublabel}</span>}
        </button>
        <span className="counts" title={`${items} items, ${g.taskIds.length} open tasks`}>
          {items}
          {g.taskIds.length > 0 && <span className="pill small">{g.taskIds.length}</span>}
        </span>
      </div>
      {person && g.key.startsWith('sender:') && (
        <div className="tier-row">
          <span className={`tier-badge tier-${g.tier ?? 'none'}`}>{tierLabel(g.tier)}</span>
          <TierSwitch value={g.tier} onChange={setTier} label={`Tier for ${g.label}`} compact />
        </div>
      )}
      {expanded && kids.length > 0 && (
        <ul className="groups nested">{kids.map((k) => <Group key={k.key} g={k} ctx={ctx} chipLabel={`${chipLabel} · ${k.label}`} />)}</ul>
      )}
      {expanded && g.messages.length > 0 && (
        <ul className="messages">
          {g.messages.map((m) => (
            <li key={m.id} className={m.importance === 'ignore' ? 'ignored' : undefined}>
              <div className={`message${p.selectedMessageId === m.id ? ' selected' : ''}`}>
                <button
                  className="message-open"
                  onClick={() => (m.kind === 'event' ? (m.taskIds[0] ? p.onSelectTask(m.taskIds[0]) : m.url && window.open(m.url, '_blank', 'noopener')) : p.onSelectMessage(m.id))}
                >
                  <span className="row between">
                    <span className="row truncate"><ImportanceMarker value={m.importance} /><span className="truncate strong">{m.title}</span></span>
                    <span className="muted small nowrap">{fmtWhen(m.observedAt)}</span>
                  </span>
                  {m.kind !== 'event' && m.system.slug !== 'google-chat' && <span className="muted small truncate">{m.from ?? m.system.label}</span>}
                  {m.snippet && <span className="small clamp2">{m.snippet}</span>}
                  <TagChips tags={m.tags} />
                </button>
                {m.kind !== 'event' && p.onAddTask && (
                  <button className="icon add-task" aria-label={`Add follow-up task for ${m.title}`} title="Add follow-up task" onClick={() => p.onAddTask!(m.id)}><Icon name="tasks" size={13} /></button>
                )}
                {m.kind !== 'event' && <MessageTriageMenu messageId={m.id} importance={m.importance} tags={m.tags} onChanged={ctx.reload} />}
              </div>
            </li>
          ))}
        </ul>
      )}
    </li>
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

/** Create a tag right from the Tags view; the full tag settings live on the Senders page. */
function NewTag({ onCreated }: { onCreated: () => void }) {
  const [name, setName] = useState('')
  const [desc, setDesc] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const create = async () => {
    if (!name.trim()) return
    setBusy(true); setError(null)
    try { await api.triage.createTag(name.trim(), null, desc.trim() || null); setName(''); setDesc(''); onCreated() }
    catch (e) { setError(e instanceof Error ? e.message.replace(/^API \d+: /, '') : String(e)) }
    finally { setBusy(false) }
  }
  return (
    <div className="new-tag">
      <form className="row" onSubmit={(e) => { e.preventDefault(); void create() }}>
        <input aria-label="New tag name" placeholder="New tag" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
        <button type="submit" disabled={!name.trim() || busy}>Add tag</button>
      </form>
      {name.trim() && (
        <input aria-label="What belongs in this tag" placeholder="What belongs here? The classifier reads this." maxLength={300} value={desc} onChange={(e) => setDesc(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void create() } }} />
      )}
      <div className="row between small">
        <span className="muted">Describe a tag and the classifier files mail into it.</span>
        <Link to="/settings#tags" className="small">Manage tags</Link>
      </div>
      {error && <p className="small alert" role="alert">{error}</p>}
    </div>
  )
}

/** Quick add under Sources › Project; the Projects page has the full editor */
function NewProject({ onCreated }: { onCreated: () => void }) {
  const [error, setError] = useState<string | null>(null)
  return (
    <div className="new-tag">
      <NewProjectForm compact onCreated={() => { setError(null); onCreated() }} onError={(e) => setError(projectErr(e))} />
      <div className="row between small">
        <span className="muted">Describe a project and the agents file tasks into it.</span>
        <Link to="/settings#projects" className="small">Manage projects</Link>
      </div>
      {error && <p className="small alert" role="alert">{error}</p>}
    </div>
  )
}
