import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { DEFAULT_PREFERENCES, type UpdatePreferences, type UserPreferences } from '@weftotum/schema'
import { api } from '../api'

type Prefs = {
  prefs: UserPreferences
  /** False until the server answers; defaults apply meanwhile */
  loaded: boolean
  /** Saves a change. Applied at once and rolled back if the server refuses it. */
  set: (patch: UpdatePreferences) => Promise<void>
}

const Ctx = createContext<Prefs>({ prefs: DEFAULT_PREFERENCES, loaded: false, set: async () => {} })

/** Your preferences, loaded once from the server and shared by every screen. */
export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [prefs, setPrefs] = useState<UserPreferences>(DEFAULT_PREFERENCES)
  const [loaded, setLoaded] = useState(false)
  useEffect(() => { api.me.preferences().then((p) => { setPrefs(p); setLoaded(true) }, () => setLoaded(true)) }, [])
  const set = useCallback(async (patch: UpdatePreferences) => {
    let before: UserPreferences = DEFAULT_PREFERENCES
    setPrefs((p) => { before = p; return { ...p, ...patch } })
    try { setPrefs(await api.me.setPreferences(patch)) } catch (e) { setPrefs(before); throw e }
  }, [])
  // Colour strength is a page-wide attribute: subtle is the default, so only vivid sets it
  useEffect(() => {
    const root = document.documentElement
    if (prefs.colorStrength === 'vivid') root.setAttribute('data-color-strength', 'vivid')
    else root.removeAttribute('data-color-strength')
  }, [prefs.colorStrength])
  return <Ctx.Provider value={{ prefs, loaded, set }}>{children}</Ctx.Provider>
}

export const usePreferences = () => useContext(Ctx)
