import { Fragment, useEffect, useState } from 'react'
import type { AdminUsageUser, AdminUsageView } from '@weftotum/schema'
import { api } from './api'

const money = (n: number) => (n === 0 ? '$0' : n < 0.01 ? '<$0.01' : `$${n.toFixed(2)}`)
const limitText = (u: AdminUsageUser) => (u.limitUsd === null ? 'no limit' : u.limitUsd === 0 ? 'AI off' : money(u.limitUsd))

/**
 * The cost meter: what the AI costs per day, per user, per agent and model, and each user's daily
 * allowance (edit it inline: blank = the default for their role, 0 = AI off).
 */
export function Usage() {
  const [data, setData] = useState<AdminUsageView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const load = () => api.admin.usage(30).then((d) => { setData(d); setError(null) }, (e) => setError(String(e)))
  useEffect(() => { void load() }, [])

  return (
    <section aria-labelledby="usage-heading" className="usage">
      <h2 id="usage-heading">AI usage</h2>
      <p className="muted small">
        Claude API spend, priced at call time. Days are UTC. Default daily allowance: {data ? `${data.defaults.userUsd === null ? 'none' : money(data.defaults.userUsd)} for users, ${data.defaults.superuserUsd === null ? 'none' : money(data.defaults.superuserUsd)} for superusers${data.defaults.totalUsd !== null ? `, ${money(data.defaults.totalUsd)} for everyone together` : ''}` : '…'}.
      </p>
      {error && <p className="alert small" role="alert">{error}</p>}
      {data && (
        <>
          <div className="usage-totals">
            <Stat label="Today" value={money(data.totals.todayUsd)} />
            <Stat label="Last 7 days" value={money(data.totals.d7Usd)} />
            <Stat label="Last 30 days" value={money(data.totals.d30Usd)} />
            <Stat label="Calls (30 days)" value={String(data.totals.calls)} />
          </div>
          <DailyChart days={data.daily} />
          {data.unattributedUsd > 0 && <p className="muted small">Not tied to a user (background calls): {money(data.unattributedUsd)} in the period.</p>}
          <table className="usage-table">
            <thead>
              <tr><th scope="col">User</th><th scope="col">Today</th><th scope="col">7 days</th><th scope="col">30 days</th><th scope="col">Calls</th><th scope="col">Daily limit</th></tr>
            </thead>
            <tbody>
              {data.users.map((u) => (
                <Fragment key={u.id}>
                  <tr>
                    <th scope="row">
                      <button className="link" aria-expanded={open === u.id} onClick={() => setOpen(open === u.id ? null : u.id)}>
                        {open === u.id ? '▾' : '▸'} {u.label}
                      </button>
                      {u.role === 'superuser' && <span className="pill small">superuser</span>}
                    </th>
                    <td>{money(u.todayUsd)}</td><td>{money(u.d7Usd)}</td><td>{money(u.d30Usd)}</td><td>{u.calls}</td>
                    <td><LimitEditor u={u} onSaved={load} onError={setError} /></td>
                  </tr>
                  {open === u.id && (
                    <tr className="usage-detail">
                      <td colSpan={6}>
                        <div className="row wrap usage-split">
                          <Breakdown title="By agent" rows={u.byAgent} />
                          <Breakdown title="By model" rows={u.byModel} />
                          <Breakdown title="By provider" rows={u.byProvider} />
                        </div>
                        {u.ownKeyD30Usd > 0 && <p className="muted small">Also {money(u.ownKeyD30Usd)} in the last 30 days on their own AI key, which they pay for (not in the totals).</p>}
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return <div className="card usage-stat"><span className="muted small">{label}</span><strong>{value}</strong></div>
}

/** Bar per day, no chart library. Hover (or focus) a bar for its value. */
function DailyChart({ days }: { days: AdminUsageView['daily'] }) {
  const max = Math.max(0.01, ...days.map((d) => d.usd))
  const w = 600, h = 120, gap = 2
  const bw = w / days.length - gap
  return (
    <figure className="usage-chart">
      <svg viewBox={`0 0 ${w} ${h + 16}`} role="img" aria-label={`Daily AI spend, last ${days.length} days, highest ${money(max)}`}>
        {days.map((d, i) => {
          const bh = d.usd > 0 ? Math.max(2, (d.usd / max) * h) : 0
          return (
            <g key={d.date}>
              <rect x={i * (w / days.length)} y={h - bh} width={bw} height={bh} className="usage-bar"><title>{`${d.date}: ${money(d.usd)}, ${d.calls} calls`}</title></rect>
            </g>
          )
        })}
        <line x1="0" y1={h + 0.5} x2={w} y2={h + 0.5} className="usage-axis" />
        <text x="0" y={h + 14} className="usage-label">{days[0]?.date}</text>
        <text x={w} y={h + 14} textAnchor="end" className="usage-label">{days.at(-1)?.date}</text>
      </svg>
      <figcaption className="muted small">Daily spend, highest {money(max)}</figcaption>
    </figure>
  )
}

function Breakdown({ title, rows }: { title: string; rows: AdminUsageUser['byAgent'] }) {
  return (
    <div>
      <div className="section-label">{title}</div>
      {rows.length === 0 ? <p className="muted small">No calls in the period.</p> : (
        <ul className="usage-breakdown">{rows.map((r) => <li key={r.name}><span>{r.name}</span><span>{money(r.usd)} · {r.calls} calls</span></li>)}</ul>
      )}
    </div>
  )
}

function LimitEditor({ u, onSaved, onError }: { u: AdminUsageUser; onSaved: () => void; onError: (e: string) => void }) {
  const [value, setValue] = useState(u.limitOverrideUsd === null ? '' : String(u.limitOverrideUsd))
  useEffect(() => { setValue(u.limitOverrideUsd === null ? '' : String(u.limitOverrideUsd)) }, [u.limitOverrideUsd])
  const save = () => {
    const v = value.trim()
    const next = v === '' ? null : Number(v)
    if (next !== null && (!Number.isFinite(next) || next < 0)) { onError('A limit is a dollar amount, 0 or more. Leave it blank for the default.'); return }
    if (next === u.limitOverrideUsd) return
    api.admin.updateUser(u.id, { aiDailyLimitUsd: next }).then(onSaved, (e) => onError(String(e)))
  }
  return (
    <span className="row usage-limit">
      <span className="muted small">$</span>
      <input aria-label={`Daily AI limit for ${u.label}`} inputMode="decimal" placeholder="default" value={value}
        onChange={(e) => setValue(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
      <span className="muted small" title="The limit that applies now">{limitText(u)}</span>
    </span>
  )
}
