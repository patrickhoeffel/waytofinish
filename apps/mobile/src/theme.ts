import AsyncStorage from '@react-native-async-storage/async-storage'
import { useEffect, useMemo, useState } from 'react'
import { StyleSheet, useColorScheme } from 'react-native'
import { THEMES, resolveTheme, tokens, type ThemeColors, type ThemePreference } from '@weftotum/ui-core'

const KEY = 'weftotum.theme'

/** Theme preference persisted on device; `system` follows the OS between light and dark. */
export function useTheme() {
  const system = useColorScheme()
  const [pref, setPref] = useState<ThemePreference>('system')
  useEffect(() => {
    AsyncStorage.getItem(KEY).then((v) => { if (v === 'light' || v === 'dark' || v === 'muted' || v === 'system') setPref(v) }).catch(() => {})
  }, [])
  const choose = (p: ThemePreference) => { setPref(p); AsyncStorage.setItem(KEY, p).catch(() => {}) }
  const name = resolveTheme(pref, system === 'dark')
  const colors = THEMES[name]
  const styles = useMemo(() => makeStyles(colors), [colors])
  return { pref, choose, name, colors, styles }
}

export const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: c.bg, padding: tokens.space.md },
    header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: tokens.space.md },
    h1: { fontSize: 20, fontWeight: '600', color: c.ink },
    card: { backgroundColor: c.surface, borderColor: c.line, borderWidth: 1, borderRadius: tokens.radius.md, padding: tokens.space.md, marginBottom: tokens.space.sm },
    proposed: { backgroundColor: c.highlight },
    title: { color: c.ink, fontSize: 16 },
    muted: { color: c.muted, fontSize: 13, marginTop: 4 },
    danger: { color: c.danger },
    input: { backgroundColor: c.surface, borderColor: c.line, borderWidth: 1, borderRadius: tokens.radius.sm, padding: 10, marginVertical: 6, color: c.ink },
  })
