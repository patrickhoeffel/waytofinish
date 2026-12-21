import { useEffect, useState } from 'react'
import type { AiSettingsView, LlmProviderId, LlmTierModels } from '@weftotum/schema'
import { ApiError } from '@weftotum/ui-core'
import { api } from '../api'

type Provider = AiSettingsView['providers'][number]
const TIERS: { key: keyof LlmTierModels; label: string; hint: string }[] = [
  { key: 'fast', label: 'Fast', hint: 'Sorting mail, safety checks' },
  { key: 'standard', label: 'Standard', hint: 'Finding tasks, meeting prep' },
  { key: 'best', label: 'Best', hint: 'Reply drafts, chat' },
]
const errText = (e: unknown) => (e instanceof ApiError ? e.detail : e instanceof Error ? e.message : String(e))
const usd = (n: number) => `$${n < 1 && n > 0 ? n.toFixed(3) : n.toFixed(2)}`

/**
 * Settings › AI: which AI the agents use. The app's own (with its daily allowance), or a key of
 * yours from Anthropic, OpenAI, Google or xAI: checked with the provider when you save it, kept
 * sealed, and never shown again beyond its last four characters. Spend on your key is yours, shown
 * here, with an optional daily cap.
 */
export function AiSection() {
  const [v, setV] = useState<AiSettingsView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [cap, setCap] = useState('')

  const load = () => api.ai.get().then((x) => { setV(x); setCap(x.own.limitUsd === null ? '' : String(x.own.limitUsd)) }, (e) => setError(errText(e)))
  useEffect(() => { void load() }, [])
  const apply = async (p: Promise<AiSettingsView>) => {
    setError(null)
    try { const x = await p; setV(x); setCap(x.own.limitUsd === null ? '' : String(x.own.limitUsd)) } catch (e) { setError(errText(e)) }
  }

  if (!v) return <div className="settings"><h2 id="ai-heading">AI</h2>{error ? <p className="alert small" role="alert">{error}</p> : <p className="muted small">Loading…</p>}</div>
  const withKeys = v.providers.filter((p) => p.key)
  const saveCap = () => {
    const n = cap.trim() === '' ? null : Number(cap)
    if (n !== null && (!Number.isFinite(n) || n < 0)) { setError('The daily cap is a dollar amount, or blank for none.'); return }
    if (n !== v.own.limitUsd) void apply(api.ai.update({ dailyLimitUsd: n }))
  }

  return (
    <div className="settings ai-settings">
      <h2 id="ai-heading">AI</h2>
      <p className="muted small">The agents that sort your mail, find tasks, prepare meetings, draft replies and chat can use the app’s AI or your own key from Anthropic, OpenAI, Google or xAI.</p>
      {error && <p className="alert small" role="alert">{error}</p>}

      <div className="card" role="radiogroup" aria-labelledby="ai-use">
        <h3 id="ai-use">Use</h3>
        <label className="pref">
          <input type="radio" name="ai-use" checked={v.active === null} disabled={!v.app.available} onChange={() => void apply(api.ai.update({ active: null }))} />
          <span className="pref-text">
            <span className="strong">Way To Finish’s AI</span>
            <span className="muted small">{v.app.available
              ? `Included, ${v.app.limitUsd === null ? 'with no daily limit' : `up to ${usd(v.app.limitUsd)} a day`}. Used today: ${usd(v.app.todayUsd)}.`
              : 'Not set up on this server. Add your own key below.'}</span>
          </span>
        </label>
        {withKeys.map((p) => (
          <label className="pref" key={p.id}>
            <input type="radio" name="ai-use" checked={v.active === p.id} onChange={() => void apply(api.ai.update({ active: p.id }))} data-testid={`ai-use-${p.id}`} />
            <span className="pref-text">
              <span className="strong">Your {p.label} key</span>
              <span className="muted small">Ending {p.key!.last4}. You pay {p.label.split(' ')[0]} directly for what the agents use.</span>
            </span>
          </label>
        ))}
        {withKeys.length > 0 && (
          <div className="pref-row">
            <span className="pref-text">
              <span className="strong">Daily cap on your own key</span>
              <span className="muted small">Today {usd(v.own.todayUsd)} · last 30 days {usd(v.own.d30Usd)}. Leave blank for no cap; resets at midnight UTC.</span>
            </span>
            <span className="ai-cap">$<input aria-label="Daily cap in dollars" inputMode="decimal" placeholder="none" value={cap} onChange={(e) => setCap(e.target.value)} onBlur={saveCap} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} /></span>
          </div>
        )}
      </div>

      <div className="card" role="group" aria-labelledby="ai-keys">
        <h3 id="ai-keys">Your keys</h3>
        {!v.canStoreKeys && <p className="alert small">This server can’t keep keys: it needs CREDENTIAL_MASTER_KEY.</p>}
        <p className="muted small">A key is checked with its provider before it’s kept, stored encrypted, and only ever sent to that provider.</p>
        {v.providers.map((p) => <ProviderRow key={p.id} p={p} active={v.active === p.id} disabled={!v.canStoreKeys} onView={setV} onError={setError} />)}
      </div>
    </div>
  )
}

function ProviderRow({ p, active, disabled, onView, onError }: { p: Provider; active: boolean; disabled: boolean; onView: (v: AiSettingsView) => void; onError: (e: string | null) => void }) {
  const [adding, setAdding] = useState(false)
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState<null | 'save' | 'check' | 'remove'>(null)
  const [models, setModels] = useState<string[] | null>(null)
  const [editing, setEditing] = useState(false)
  const [note, setNote] = useState<string | null>(null)

  const run = async (what: 'save' | 'check' | 'remove', f: () => Promise<void>) => {
    setBusy(what); onError(null); setNote(null)
    try { await f() } catch (e) { onError(errText(e)) } finally { setBusy(null) }
  }
  const save = () => run('save', async () => {
    const r = await api.ai.saveKey(p.id, key)
    setModels(r.models); setKey(''); setAdding(false); onView(r)
    setNote(`Saved. ${p.label.split(' ')[0]} lists ${r.models.length} models for this key.`)
  })
  const check = () => run('check', async () => {
    const r = await api.ai.checkKey(p.id)
    if (r.ok) { setModels(r.models); setNote(`The key works. ${r.models.length} models available.`) } else onError(r.error)
  })
  const remove = () => run('remove', async () => { onView(await api.ai.removeKey(p.id)); setModels(null); setEditing(false) })

  return (
    <div className="ai-provider" data-testid={`ai-provider-${p.id}`}>
      <div className="pref-row">
        <span className="pref-text">
          <span className="strong">{p.label}{active ? <span className="ai-in-use small"> · in use</span> : null}</span>
          <span className="muted small">
            {p.key
              ? <>Key ending {p.key.last4}{p.key.lastError ? <span className="alert"> · {p.key.lastError}</span> : p.key.checkedAt ? ' · working' : ''}</>
              : <>No key. <a href={p.keysUrl} target="_blank" rel="noreferrer">Get one from {p.label.split(' ')[0]}</a></>}
          </span>
        </span>
        <span className="ai-actions">
          {p.key && <button className="small" disabled={!!busy} onClick={() => { setEditing(!editing); if (!models) void check() }}>Models</button>}
          {p.key && <button className="small" disabled={!!busy} onClick={check}>{busy === 'check' ? 'Checking…' : 'Check'}</button>}
          <button className={p.key ? 'small' : 'small primary'} disabled={disabled || !!busy} onClick={() => setAdding(!adding)}>{p.key ? 'Replace' : 'Add key'}</button>
          {p.key && <button className="small" disabled={!!busy} onClick={remove}>{busy === 'remove' ? 'Removing…' : 'Remove'}</button>}
        </span>
      </div>
      {adding && (
        <form className="ai-key-form" onSubmit={(e) => { e.preventDefault(); void save() }}>
          <input type="password" autoComplete="off" spellCheck={false} aria-label={`${p.label} API key`} placeholder="Paste your API key" value={key} onChange={(e) => setKey(e.target.value)} />
          <button className="primary small" type="submit" disabled={key.trim().length < 8 || !!busy}>{busy === 'save' ? 'Checking…' : 'Save'}</button>
          <button className="small" type="button" onClick={() => { setAdding(false); setKey('') }}>Cancel</button>
        </form>
      )}
      {note && <p className="muted small" role="status">{note}</p>}
      {editing && p.key && <ModelPicker p={p} models={models} onView={onView} onError={onError} />}
    </div>
  )
}

/** The model for each tier: the provider's default unless you choose another it lists for your key */
function ModelPicker({ p, models, onView, onError }: { p: Provider; models: string[] | null; onView: (v: AiSettingsView) => void; onError: (e: string | null) => void }) {
  const chosen = p.key!.models
  const set = async (tier: keyof LlmTierModels, value: string) => {
    onError(null)
    const next: LlmTierModels = { ...chosen }
    if (value === p.defaults[tier]) delete next[tier]; else next[tier] = value
    try { onView(await api.ai.setModels(p.id as LlmProviderId, next)) } catch (e) { onError(errText(e)) }
  }
  return (
    <div className="ai-models">
      {TIERS.map((t) => {
        const current = chosen[t.key] ?? p.defaults[t.key]
        const options = [...new Set([p.defaults[t.key], current, ...(models ?? [])])]
        return (
          <label key={t.key} className="ai-model">
            <span className="small"><span className="strong">{t.label}</span> <span className="muted">{t.hint}</span></span>
            <select value={current} onChange={(e) => void set(t.key, e.target.value)} aria-label={`${t.label} model`}>
              {options.map((m) => <option key={m} value={m}>{m}{m === p.defaults[t.key] ? ' (default)' : ''}</option>)}
            </select>
          </label>
        )
      })}
      {!models && <p className="muted small">Loading the models your key can use…</p>}
    </div>
  )
}
