import { useEffect, useMemo, useState } from 'react'
import type { SenderView, TagView, Tier, TriageRunResult } from '@weftotum/schema'
import { ApiError } from '@weftotum/ui-core'
import { api } from '../api'
import { fmtWhen } from '../components/time'
import { Segmented } from '../components/Segmented'
import { TierSwitch, tierLabel } from '../components/TriageControls'

type Filter = 'unreviewed' | 'all' | Tier

const errText = (e: unknown) => {
  if (e instanceof ApiError) {
    if (e.status === 404) return 'Triage is not available on this server yet.'
    const body = e.message.replace(/^API \d+: /, '')
    try { return (JSON.parse(body) as { error?: string }).error ?? body } catch { return body }
  }
  return e instanceof Error ? e.message : String(e)
}

const SOURCE_WORDS: Record<string, string> = { rule: 'by rule', history: 'from your history', model: 'suggested by the classifier', user: 'set by you' }

/** Theme-safe swatches: each maps to a role colour so tags stay legible in every theme. */
const SWATCHES = [
  { name: 'Accent', value: 'var(--accent)' },
  { name: 'Rule', value: 'var(--rule)' },
  { name: 'Ink', value: 'var(--ink)' },
  { name: 'Muted', value: 'var(--muted)' },
  { name: 'Success', value: 'var(--ok)' },
]

/**
 * Senders review: who matters (Important), who sometimes does (Sometimes, judged per message), and
 * who doesn't (Ignore: not sent to the extractor). New senders come first. Plus the tag folders.
 */
export function TriagePage() {
  const [senders, setSenders] = useState<SenderView[] | null>(null)
  const [tags, setTags] = useState<TagView[] | null>(null)
  const [filter, setFilter] = useState<Filter>('unreviewed')
  const [error, setError] = useState<string | null>(null)
  const [run, setRun] = useState<{ busy: boolean; result: TriageRunResult | null; error: string | null }>({ busy: false, result: null, error: null })
  const [newTag, setNewTag] = useState('')

  const load = () => {
    api.triage.senders().then((s) => { setSenders(s); setError(null) }, (e) => { setSenders([]); setError(errText(e)) })
    api.triage.tags().then((t) => { setTags(t); if (window.location.hash === '#tags') setTimeout(() => document.getElementById('tags')?.scrollIntoView(), 0) }, () => setTags([]))
  }
  useEffect(load, [])

  const shown = useMemo(() => {
    const list = (senders ?? []).filter((s) => (filter === 'all' ? true : filter === 'unreviewed' ? s.unreviewed : s.tier === filter))
    return list.sort((a, b) => Number(b.unreviewed) - Number(a.unreviewed) || (b.lastSeen ?? '').localeCompare(a.lastSeen ?? ''))
  }, [senders, filter])
  const count = (f: Filter) => (senders ?? []).filter((s) => (f === 'all' ? true : f === 'unreviewed' ? s.unreviewed : s.tier === f)).length

  const setTier = async (s: SenderView, tier: Tier) => {
    setSenders((list) => list?.map((x) => (x.id === s.id ? { ...x, tier, tierSource: 'user', tierReason: null, unreviewed: false } : x)) ?? null)
    try { await api.triage.setSenderTier(s.id, tier) } catch (e) { setError(errText(e)); load() }
  }

  const classify = async () => {
    setRun({ busy: true, result: null, error: null })
    try { const result = await api.triage.run(); setRun({ busy: false, result, error: null }); load() } catch (e) { setRun({ busy: false, result: null, error: errText(e) }) }
  }

  return (
    <section aria-labelledby="triage-heading" className="triage-page">
      <div className="row between wrap">
        <h2 id="triage-heading">Senders</h2>
        <button className="primary" onClick={() => void classify()} disabled={run.busy}>{run.busy ? 'Classifying…' : 'Classify now'}</button>
      </div>
      <p className="muted">
        <strong>Important</strong>: always read and extracted, listed first. <strong>Sometimes</strong>: judged message by message.{' '}
        <strong>Ignore</strong>: kept out of the way and not sent to the extractor. Your choice always wins over the classifier's.
      </p>
      {run.result && (
        <p className="muted notice" role="status">
          Classified {run.result.classified} messages ({run.result.byRule} by rule, {run.result.byHistory} from history, {run.result.byModel} by the classifier),
          tiered {run.result.sendersTiered} senders{run.result.tagsCreated ? `, created ${run.result.tagsCreated} tags` : ''}.
          {run.result.errors.length > 0 && ` ${run.result.errors.length} errors: ${run.result.errors[0]}`}
        </p>
      )}
      {run.error && <p className="muted alert" role="alert">{run.error}</p>}
      {error && <p className="muted alert" role="alert">{error}</p>}

      <div className="row wrap" style={{ margin: '12px 0' }}>
        <Segmented<Filter>
          label="Show senders"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'unreviewed', label: `Unreviewed (${count('unreviewed')})` },
            { value: 'all', label: `All (${count('all')})` },
            { value: 'important', label: `Important (${count('important')})` },
            { value: 'sometimes', label: `Sometimes (${count('sometimes')})` },
            { value: 'ignore', label: `Ignore (${count('ignore')})` },
          ]}
        />
      </div>

      {senders === null && <p className="muted">Loading…</p>}
      {senders && shown.length === 0 && !error && <p className="muted">{filter === 'unreviewed' ? 'Every sender has been reviewed.' : 'No senders here.'}</p>}
      <ul className="sender-list">
        {shown.map((s) => (
          <li key={s.id} className={`card sender${s.tier === 'ignore' ? ' ignored' : ''}`}>
            <div className="sender-main">
              <div className="row wrap">
                <strong>{s.name}</strong>
                {s.unreviewed && <span className="pill small">new</span>}
              </div>
              <div className="small muted">{s.email ?? 'no address'} · {s.messages} message{s.messages === 1 ? '' : 's'}{s.lastSeen ? ` · last ${fmtWhen(s.lastSeen)}` : ''}</div>
              <div className="small">
                <span className={`tier-badge tier-${s.tier ?? 'none'}`}>{tierLabel(s.tier)}</span>
                {s.tierSource && <span className="muted"> {SOURCE_WORDS[s.tierSource] ?? s.tierSource}{s.tierReason ? `: ${s.tierReason}` : ''}</span>}
              </div>
            </div>
            <TierSwitch value={s.tierSource === 'user' || !s.unreviewed ? s.tier : s.tier} onChange={(t) => void setTier(s, t)} label={`Tier for ${s.name}`} />
          </li>
        ))}
      </ul>

      <h3 id="tags" style={{ marginTop: 32, scrollMarginTop: 72 }}>Tags</h3>
      <p className="muted">Folders the classifier fills from each message's source, sender, time and content. Rename, recolour or add your own.</p>
      <form className="row" onSubmit={(e) => { e.preventDefault(); if (!newTag.trim()) return; void api.triage.createTag(newTag.trim()).then(() => { setNewTag(''); load() }, (err) => setError(errText(err))) }}>
        <input aria-label="New tag" placeholder="New tag" value={newTag} onChange={(e) => setNewTag(e.target.value)} />
        <button type="submit">Add tag</button>
      </form>
      <ul className="tag-list">
        {tags?.map((t) => <TagRow key={t.id} t={t} onChanged={load} onError={(e) => setError(errText(e))} />)}
        {tags?.length === 0 && <li className="muted small">No tags yet. Classify now creates the default set.</li>}
      </ul>
    </section>
  )
}

function TagRow({ t, onChanged, onError }: { t: TagView; onChanged: () => void; onError: (e: unknown) => void }) {
  const [name, setName] = useState(t.name)
  const [confirm, setConfirm] = useState(false)
  const save = (patch: { name?: string; color?: string | null }) => api.triage.updateTag(t.id, patch).then(onChanged, onError)
  return (
    <li className="tag-row row wrap">
      <span className="tag-chip" style={t.color ? { borderColor: t.color } : undefined}>{t.name}</span>
      <input aria-label={`Rename ${t.name}`} value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name.trim() !== t.name && void save({ name: name.trim() })} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
      <span className="swatches" role="radiogroup" aria-label={`Colour for ${t.name}`}>
        {SWATCHES.map((c) => (
          <button key={c.name} type="button" role="radio" aria-checked={t.color === c.value} aria-label={c.name} className={`swatch${t.color === c.value ? ' on' : ''}`} style={{ background: c.value }} onClick={() => void save({ color: c.value })} />
        ))}
      </span>
      <span className="small muted">{t.messages} message{t.messages === 1 ? '' : 's'}{t.builtin ? ' · built in' : ''}</span>
      {!t.builtin && (confirm
        ? <span className="row"><button type="button" onClick={() => setConfirm(false)}>Cancel</button><button type="button" className="danger-outline" onClick={() => void api.triage.deleteTag(t.id).then(onChanged, onError)}>Delete tag</button></span>
        : <button type="button" className="danger-outline" onClick={() => setConfirm(true)}>Delete</button>)}
    </li>
  )
}
