import { useEffect, useRef, useState, type ReactNode } from 'react'
import { usePreferences } from '../components/preferences'
import { SendersSection, TagsSection } from './Triage'
import { ProjectsPage } from './Projects'
import { SetupPage } from './Setup'
import { AccountSection } from './Account'
import { AiSection } from './Ai'
import { ThemePicker } from '@weftotum/ui-web'
import { ZonePicker } from '../components/ZonePicker'
import { Segmented } from '../components/Segmented'
import { setZonePreference } from '../components/zone'
import { ZONE_CHANGED } from '../components/account'
import { ChatSettingsSection } from '../components/Chat'

/** The sections, in order. Each has its own address: /settings#tags and so on. */
export const SETTINGS_SECTIONS = [
  { id: 'account', label: 'Account', hint: 'Who you are' },
  { id: 'setup', label: 'Setup', hint: 'Connections' },
  { id: 'ai', label: 'AI', hint: 'The app’s AI or your own key' },
  { id: 'senders', label: 'Senders', hint: 'Who matters' },
  { id: 'tags', label: 'Tags', hint: 'Folders the classifier fills' },
  { id: 'projects', label: 'Projects', hint: 'What your tasks belong to' },
  { id: 'chat', label: 'Chat', hint: 'The assistant and its memory' },
  { id: 'preferences', label: 'Preferences', hint: 'How the app behaves' },
] as const
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]['id']

const CONTENT: Record<SettingsSection, () => ReactNode> = {
  account: () => <AccountSection />,
  senders: () => <SendersSection />,
  tags: () => <TagsSection />,
  projects: () => <ProjectsPage />,
  chat: () => <ChatSettingsSection />,
  preferences: () => <PreferencesSection />,
  setup: () => <SetupPage />,
  ai: () => <AiSection />,
}

const sectionFromHash = (): SettingsSection | null => {
  const h = window.location.hash.slice(1)
  return SETTINGS_SECTIONS.some((s) => s.id === h) ? (h as SettingsSection) : null
}

/**
 * Everything you configure, on one page: a left-hand nav jumps straight to each section and shows
 * where you are as you scroll.
 */
export function SettingsPage() {
  const [active, setActive] = useState<SettingsSection>(() => sectionFromHash() ?? SETTINGS_SECTIONS[0].id)
  const refs = useRef<Partial<Record<SettingsSection, HTMLElement | null>>>({})
  // While a nav click is scrolling, the scroll spy keeps quiet so the highlight does not flicker
  const jumping = useRef(0)

  const go = (id: SettingsSection, behavior: ScrollBehavior = 'smooth') => {
    setActive(id)
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#${id}`)
    jumping.current = Date.now()
    refs.current[id]?.scrollIntoView({ behavior, block: 'start' })
    refs.current[id]?.focus({ preventScroll: true })
  }

  // Arriving at /settings#tags: go there, and again once the sections above have loaded and grown
  useEffect(() => {
    const target = sectionFromHash()
    if (!target) return
    go(target, 'auto')
    const t = [300, 900].map((ms) => setTimeout(() => { if (sectionFromHash() === target) refs.current[target]?.scrollIntoView({ block: 'start' }) }, ms))
    return () => t.forEach(clearTimeout)
  }, [])

  // Scroll spy: the active section is the last one whose top has reached the line just under the
  // sticky top bar (and, on a phone, the section tabs under it)
  const navRef = useRef<HTMLElement>(null)
  useEffect(() => {
    let frame = 0
    const spy = () => {
      frame = 0
      if (Date.now() - jumping.current < 800) return
      const nav = navRef.current
      const stacked = nav ? getComputedStyle(nav).position === 'sticky' && nav.getBoundingClientRect().width > window.innerWidth * 0.6 : false
      const line = (stacked && nav ? nav.getBoundingClientRect().bottom : document.querySelector<HTMLElement>('.app > nav.topbar')?.getBoundingClientRect().bottom ?? 0) + 80
      let current: SettingsSection = SETTINGS_SECTIONS[0].id
      for (const sec of SETTINGS_SECTIONS) { const el = refs.current[sec.id]; if (el && el.getBoundingClientRect().top <= line) current = sec.id }
      // At the very bottom the last section is current even if it is short
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) current = SETTINGS_SECTIONS.at(-1)!.id
      setActive(current)
    }
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(spy) }
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    return () => { window.removeEventListener('scroll', onScroll); window.removeEventListener('resize', onScroll); if (frame) cancelAnimationFrame(frame) }
  }, [])
  // On a phone the tabs scroll sideways: keep the active one in view
  useEffect(() => {
    navRef.current?.querySelector<HTMLElement>('a.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active])

  return (
    <div className="settings-layout">
      <nav className="settings-nav" aria-label="Settings sections" ref={navRef}>
        <h1 className="settings-title">Settings</h1>
        <ul>
          {SETTINGS_SECTIONS.map((s) => (
            <li key={s.id}>
              <a href={`#${s.id}`} aria-current={active === s.id ? 'true' : undefined} className={active === s.id ? 'on' : ''}
                onClick={(e) => { e.preventDefault(); go(s.id) }}>
                <span className="strong">{s.label}</span>
                <span className="muted small">{s.hint}</span>
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <div className="settings-sections">
        {SETTINGS_SECTIONS.map((s) => (
          <section key={s.id} id={s.id} ref={(el) => { refs.current[s.id] = el }} tabIndex={-1} aria-labelledby={`${s.id}-heading`} className="settings-section">
            {CONTENT[s.id]()}
          </section>
        ))}
      </div>
    </div>
  )
}

/** Personal preferences. Saved to your account as soon as you change them. */
function PreferencesSection() {
  const { prefs, loaded, set } = usePreferences()
  const [error, setError] = useState<string | null>(null)
  const change = (patch: Parameters<typeof set>[0]) => { setError(null); set(patch).catch((e) => setError(e instanceof Error ? e.message : String(e))) }
  return (
    <div className="settings">
      <h2 id="preferences-heading">Preferences</h2>
      <p className="muted small">Saved to your account, so they apply on every device.</p>
      {error && <p className="alert small" role="alert">Could not save: {error}</p>}

      <div className="card" role="group" aria-labelledby="settings-display">
        <h3 id="settings-display">Display</h3>
        <p className="muted small">Time zone and theme are kept in this browser; colour strength follows your account.</p>
        <div className="pref-row">
          <span className="pref-text"><span className="strong">Time zone</span><span className="muted small">Times are shown in this zone. Auto follows your device as you travel.</span></span>
          <ZonePicker onChange={(pref) => { setZonePreference(pref); window.dispatchEvent(new Event(ZONE_CHANGED)) }} />
        </div>
        <div className="pref-row">
          <span className="pref-text"><span className="strong">Theme</span><span className="muted small">Light, dark, muted, or follow the system.</span></span>
          <ThemePicker />
        </div>
        <div className="pref-row">
          <span className="pref-text"><span className="strong">Color strength</span><span className="muted small">How strong the source colours are on the Focus ring and its lanes, in any theme.</span></span>
          <Segmented<'subtle' | 'vivid'> label="Color strength" value={prefs.colorStrength}
            options={[{ value: 'subtle', label: 'Subtle' }, { value: 'vivid', label: 'Vivid' }]}
            onChange={(v) => change({ colorStrength: v })} />
        </div>
      </div>

      <div className="card" role="group" aria-labelledby="settings-tasks">
        <h3 id="settings-tasks">Tasks</h3>
        <label className="pref">
          <input type="checkbox" role="switch" checked={prefs.confirmDelete} disabled={!loaded} onChange={(e) => change({ confirmDelete: e.target.checked })} />
          <span className="pref-text">
            <span className="strong">Confirm before deleting</span>
            <span className="muted small">Ask before a task is deleted. When off, the trash button deletes right away, and deletes can’t be undone. Deleting a meeting also deletes its prep and follow-ups.</span>
          </span>
        </label>
      </div>

      <div className="card" role="group" aria-labelledby="settings-sync">
        <h3 id="settings-sync">Syncing</h3>
        <label className="pref">
          <input type="checkbox" role="switch" checked={prefs.autoSync} disabled={!loaded} onChange={(e) => change({ autoSync: e.target.checked })} />
          <span className="pref-text">
            <span className="strong">Sync in the background</span>
            <span className="muted small">Check mail, chat and calendars for anything new every ten minutes, even when the app is closed. When off, nothing syncs until you press the Sync button at the top.</span>
          </span>
        </label>
      </div>

      <div className="card" role="group" aria-labelledby="settings-projects">
        <h3 id="settings-projects">Projects</h3>
        <label className="pref">
          <input type="checkbox" role="switch" checked={prefs.agentProjects} disabled={!loaded} onChange={(e) => change({ agentProjects: e.target.checked })} />
          <span className="pref-text">
            <span className="strong">Let agents start projects</span>
            <span className="muted small">When a new task fits none of your projects, an agent may start one for it, listed under Started by agents in Projects. When off, agents only file tasks into projects that already exist.</span>
          </span>
        </label>
      </div>
    </div>
  )
}
