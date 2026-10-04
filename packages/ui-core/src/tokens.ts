/**
 * Design tokens shared by every front end. One source of truth: web generates CSS variables from
 * these, mobile reads them directly.
 *
 * Roles, not colors. Components use roles (`accent`, `danger`); themes decide what each role looks like.
 *  - accent      primary buttons, links, focus
 *  - onAccent    text on an accent fill
 *  - highlight   quiet emphasis: selected rows, "proposed by your agents", badges
 *  - danger      destructive actions and errors only
 *  - ok          success states
 *  - rule        decorative hairlines and the active-tab underline; never text
 */
export type ThemeColors = {
  bg: string
  surface: string
  ink: string
  muted: string
  line: string
  accent: string
  onAccent: string
  highlight: string
  danger: string
  ok: string
  rule: string
}

export const THEMES = {
  light: {
    bg: '#faf7f2', surface: '#ffffff', ink: '#1f1a17', muted: '#6b625b', line: '#e6ded4',
    accent: '#8a4b2f', onAccent: '#ffffff', highlight: '#f3e7d6', danger: '#a63d2f', ok: '#3f7a4e', rule: '#c9a27e',
  },
  dark: {
    bg: '#17140f', surface: '#211d18', ink: '#f1ebe3', muted: '#a79c91', line: '#342d26',
    accent: '#d08a63', onAccent: '#17140f', highlight: '#2e2720', danger: '#e07a6c', ok: '#7fbf8e', rule: '#8a6a4f',
  },
  /**
   * Muted: white, gray, tan, gold, navy, with terracotta held back for danger alone.
   * Navy carries the ink and the primary action; gold is a highlight and a hairline, never text on
   * white (it fails contrast); tan is the line and wash; gray is secondary text.
   */
  muted: {
    bg: '#f7f5f0', surface: '#ffffff', ink: '#1e2b45', muted: '#6b6b6b', line: '#ddd3c2',
    accent: '#1e2b45', onAccent: '#ffffff', highlight: '#f1e6c8', danger: '#b4573a', ok: '#1e2b45', rule: '#b8963e',
  },
} as const satisfies Record<string, ThemeColors>

export type ThemeName = keyof typeof THEMES
/** What the user picks. `system` follows the OS between light and dark. */
export type ThemePreference = ThemeName | 'system'
export const THEME_PREFERENCES: { value: ThemePreference; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'muted', label: 'Muted' },
]

export const resolveTheme = (pref: ThemePreference, systemDark: boolean): ThemeName =>
  pref === 'system' ? (systemDark ? 'dark' : 'light') : pref

export const tokens = {
  /** Kept for callers that predate themes; prefer THEMES[name]. */
  color: { light: THEMES.light, dark: THEMES.dark, muted: THEMES.muted },
  radius: { sm: 6, md: 10, lg: 16 },
  space: { xs: 4, sm: 8, md: 16, lg: 24, xl: 40 },
  font: { body: 'Inter, system-ui, -apple-system, sans-serif', mono: 'ui-monospace, SFMono-Regular, Menlo, monospace' },
} as const

const kebab = (s: string) => s.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)

/** CSS custom properties for every theme, keyed off `data-theme` on the root element. */
export function themeCss(): string {
  const block = (sel: string, c: ThemeColors) =>
    `${sel}{${Object.entries(c).map(([k, v]) => `--${kebab(k)}:${v}`).join(';')};color-scheme:${sel.includes('dark') ? 'dark' : 'light'}}`
  return [
    block(':root', THEMES.light),
    `@media (prefers-color-scheme: dark){${block(':root:not([data-theme])', THEMES.dark)}}`,
    ...Object.entries(THEMES).map(([name, c]) => block(`:root[data-theme="${name}"]`, c)),
  ].join('\n')
}
