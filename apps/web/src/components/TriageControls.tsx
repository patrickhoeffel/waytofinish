import { useEffect, useState } from 'react'
import type { MessageView, TagView, Tier } from '@weftotum/schema'
import { api } from '../api'
import { Icon } from './Icon'

/** Triage tiers in the order people think about them. */
export const TIERS: { value: Tier; label: string }[] = [
  { value: 'important', label: 'Important' },
  { value: 'sometimes', label: 'Sometimes' },
  { value: 'ignore', label: 'Ignore' },
]
export const tierLabel = (t: Tier | null | undefined) => TIERS.find((x) => x.value === t)?.label ?? 'Not set'

/** Three-way tier switch, exposed as a radio group. */
export function TierSwitch({ value, onChange, label, compact = false }: { value: Tier | null | undefined; onChange: (t: Tier) => void; label: string; compact?: boolean }) {
  return (
    <div className={`tier-switch${compact ? ' compact' : ''}`} role="radiogroup" aria-label={label}>
      {TIERS.map((t) => (
        <button key={t.value} type="button" role="radio" aria-checked={value === t.value} className={`tier-${t.value}${value === t.value ? ' on' : ''}`} onClick={(e) => { e.stopPropagation(); onChange(t.value) }}>
          {compact ? t.label[0] : t.label}
          {compact && <span className="sr-only">{t.label.slice(1)}</span>}
        </button>
      ))}
    </div>
  )
}

/** Important: filled accent dot. Sometimes: hollow dot. Ignore and unclassified: nothing (ignore dims the row). */
export function ImportanceMarker({ value }: { value: Tier | null | undefined }) {
  if (value !== 'important' && value !== 'sometimes') return null
  return <span className={`importance-dot ${value}`} role="img" aria-label={tierLabel(value)} title={tierLabel(value)} />
}

export function TagChips({ tags, max = 2 }: { tags: MessageView['tags']; max?: number }) {
  if (!tags?.length) return null
  const shown = tags.slice(0, max)
  return (
    <span className="tag-chips">
      {shown.map((t) => <span key={t.id} className="tag-chip" style={t.color ? { borderColor: t.color } : undefined}>{t.name}</span>)}
      {tags.length > max && <span className="tag-chip more" title={tags.slice(max).map((t) => t.name).join(', ')}>+{tags.length - max}</span>}
    </span>
  )
}

/**
 * Small menu to set one message's importance and tags. The user's choice always wins over the
 * classifier's. Tag list is loaded when the menu opens.
 */
export function MessageTriageMenu({ messageId, importance, tags, onChanged, align = 'right' }: {
  messageId: string
  importance: Tier | null | undefined
  tags: MessageView['tags']
  onChanged: () => void
  align?: 'left' | 'right'
}) {
  const [open, setOpen] = useState(false)
  const [all, setAll] = useState<TagView[] | null>(null)
  const [selected, setSelected] = useState<string[]>((tags ?? []).map((t) => t.id))
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { setSelected((tags ?? []).map((t) => t.id)) }, [tags])
  useEffect(() => {
    if (!open || all) return
    api.triage.tags().then(setAll, () => { setAll([]); setError('Tags are not available yet.') })
  }, [open])

  const setImportance = (t: Tier) => api.triage.setMessageImportance(messageId, t).then(onChanged, () => setError('Could not save importance.'))
  const toggleTag = (id: string) => {
    const next = selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]
    setSelected(next)
    api.triage.setMessageTags(messageId, next).then(onChanged, () => setError('Could not save tags.'))
  }

  return (
    <span className="menu-anchor" onClick={(e) => e.stopPropagation()}>
      <button type="button" className="icon" aria-label="Importance and tags" aria-expanded={open} title="Importance and tags" onClick={() => setOpen(!open)}>
        <Icon name="tag" size={13} />
      </button>
      {open && (
        <span className={`menu triage-menu ${align}`} role="dialog" aria-label="Importance and tags">
          <span className="small muted">Importance</span>
          <TierSwitch value={importance} onChange={(t) => void setImportance(t)} label="Message importance" />
          <span className="small muted">Tags</span>
          {all === null && <span className="small muted">Loading…</span>}
          {all?.length === 0 && !error && <span className="small muted">No tags yet. Create them on the Senders page.</span>}
          <span className="tag-picks">
            {all?.map((t) => (
              <label key={t.id} className="tag-pick small">
                <input type="checkbox" checked={selected.includes(t.id)} onChange={() => toggleTag(t.id)} />
                <span className="tag-chip" style={t.color ? { borderColor: t.color } : undefined}>{t.name}</span>
              </label>
            ))}
          </span>
          {error && <span className="small alert">{error}</span>}
          <span className="row" style={{ justifyContent: 'flex-end' }}><button type="button" onClick={() => setOpen(false)}>Done</button></span>
        </span>
      )}
    </span>
  )
}
