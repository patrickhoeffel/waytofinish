import { useEffect, useState } from 'react'
import { THEME_PREFERENCES, themeCss, type ThemePreference } from '@weftotum/ui-core'

const KEY = 'weftotum.theme'

// Inject the generated theme variables once, before first render.
if (typeof document !== 'undefined' && !document.getElementById('weftotum-themes')) {
  const style = document.createElement('style')
  style.id = 'weftotum-themes'
  style.textContent = themeCss()
  document.head.prepend(style)
}

const read = (): ThemePreference => {
  try {
    const v = localStorage.getItem(KEY)
    return v === 'light' || v === 'dark' || v === 'muted' ? v : 'system'
  } catch {
    return 'system'
  }
}

/** `system` removes the attribute so the prefers-color-scheme rule decides. */
const apply = (pref: ThemePreference) => {
  const root = document.documentElement
  if (pref === 'system') root.removeAttribute('data-theme')
  else root.setAttribute('data-theme', pref)
}

export function useThemePreference(): [ThemePreference, (p: ThemePreference) => void] {
  const [pref, setPref] = useState<ThemePreference>(read)
  useEffect(() => {
    apply(pref)
    try { localStorage.setItem(KEY, pref) } catch { /* per-viewer convenience only */ }
  }, [pref])
  return [pref, setPref]
}

export function ThemePicker() {
  const [pref, setPref] = useThemePreference()
  return (
    <select aria-label="Theme" value={pref} onChange={(e) => setPref(e.target.value as ThemePreference)}>
      {THEME_PREFERENCES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
    </select>
  )
}
