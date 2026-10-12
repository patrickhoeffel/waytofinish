import { useEffect, useMemo, useState } from 'react'
import type { SenderView, TagView, Tier, TriageRunResult } from '@weftotum/schema'
import { ApiError } from '@weftotum/ui-core'
import { api } from '../api'
import { fmtWhen } from '../components/time'
import { Segmented } from '../components/Segmented'
import { SWATCHES } from '../components/swatches'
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


/** Tells the Tags section to reload (Classify now can create tags) */
const TAGS_CHANGED = 'weftotum:tags-changed'

/**
 * Senders review: who matters (Important), who sometimes does (Sometimes, judged per message), and
 * who doesn't (Ignore: not sent to the extractor). New senders come first.
 */
export function SendersSection() {
  const [senders, setSenders] = useState<SenderView[] | null>(null)
  const [filter, setFilter] = useState<Filter>('unreviewed')
  const [error, setError] = useState<string | null>(null)
  const [run, setRun] = useState<{ busy: boolean; result: TriageRunResult | null; error: string | null }>({ busy: false, result: null, error: null })

  const load = () => {
    api.triage.senders().then((s) => { setSenders(s); setError(null) }, (e) => { setSenders([]); setError(errText(e)) })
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
    try { const result = await api.triage.run(); setRun({ busy: false, result, error: null }); load(); window.dispatchEvent(new Event(TAGS_CHANGED)) } catch (e) { setRun({ busy: false, result: null, error: errText(e) }) }
  }

  return (
    <div className="triage-page">
      <div className="row between wrap">
        <h2 id="senders-heading">Senders</h2>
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

    </div>
  )
}

/**
 * Tags: folders the classifier fills. Describe what belongs in each and the classifier follows it.
 */
export function TagsSection() {
  const [tags, setTags] = useState<TagView[] | null>(null)
  const [newTag, setNewTag] = useState('')
  const [newDesc, setNewDesc] = useState('')
  const [retagging, setRetagging] = useState(false)
  const [retagNote, setRetagNote] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = () => { api.triage.tags().then(setTags, (e) => { setTags([]); setError(errText(e)) }) }
  useEffect(() => {
    load()
    window.addEventListener(TAGS_CHANGED, load)
    return () => window.removeEventListener(TAGS_CHANGED, load)
  }, [])
  return (
    <div className="tags-section">
      <h2 id="tags-heading">Tags</h2>
      {error && <p className="muted alert" role="alert">{error}</p>}
      <p className="muted">
        Folders the classifier fills from each message's source, sender, time and content. Describe what belongs in a tag and the
        classifier follows it. New mail uses descriptions right away; <strong>Re-tag recent mail</strong> applies them to your last 200 messages
        (tags you set by hand are kept; about one model call per 20 messages).
      </p>
      <form className="new-tag-form" onSubmit={(e) => { e.preventDefault(); if (!newTag.trim()) return; void api.triage.createTag(newTag.trim(), null, newDesc.trim() || null).then(() => { setNewTag(''); setNewDesc(''); load() }, (err) => setError(errText(err))) }}>
        <input aria-label="New tag" placeholder="New tag" maxLength={40} value={newTag} onChange={(e) => setNewTag(e.target.value)} />
        <input aria-label="New tag description" placeholder="What belongs here? e.g. anything about the HHLM board: agendas, reports, minutes" maxLength={300} value={newDesc} onChange={(e) => setNewDesc(e.target.value)} />
        <button type="submit">Add tag</button>
      </form>
      <div className="row">
        <button type="button" disabled={retagging} onClick={() => { setRetagging(true); setRetagNote(null); void api.triage.retag().then((r) => setRetagNote(`Re-tagged ${r.classified} messages${r.tagsCreated ? `, ${r.tagsCreated} new tags` : ''}${r.errors.length ? `. ${r.errors.length} problems: ${r.errors[0]}` : '.'}`), (err) => setRetagNote(errText(err))).finally(() => { setRetagging(false); load() }) }}>
          {retagging ? 'Re-tagging…' : 'Re-tag recent mail'}
        </button>
        {retagNote && <span className="small" role="status">{retagNote}</span>}
      </div>
      <ul className="tag-list">
        {tags?.map((t) => <TagRow key={t.id} t={t} onChanged={load} onError={(e) => setError(errText(e))} />)}
        {tags?.length === 0 && <li className="muted small">No tags yet. Classify now creates the default set.</li>}
      </ul>
    </div>
  )
}

function TagRow({ t, onChanged, onError }: { t: TagView; onChanged: () => void; onError: (e: unknown) => void }) {
  const [name, setName] = useState(t.name)
  const [desc, setDesc] = useState(t.description ?? '')
  const [confirm, setConfirm] = useState(false)
  const save = (patch: { name?: string; color?: string | null; description?: string | null }) => api.triage.updateTag(t.id, patch).then(onChanged, onError)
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
      <textarea
        className="tag-desc"
        aria-label={`What belongs in ${t.name}`}
        placeholder="What belongs here? The classifier reads this."
        rows={2}
        maxLength={300}
        value={desc}
        onChange={(e) => setDesc(e.target.value)}
        onBlur={() => { if (desc.trim() !== (t.description ?? '')) void save({ description: desc.trim() || null }) }}
      />
      {!t.builtin && (confirm
        ? <span className="row"><button type="button" onClick={() => setConfirm(false)}>Cancel</button><button type="button" className="danger-outline" onClick={() => void api.triage.deleteTag(t.id).then(onChanged, onError)}>Delete tag</button></span>
        : <button type="button" className="danger-outline" onClick={() => setConfirm(true)}>Delete</button>)}
    </li>
  )
}
