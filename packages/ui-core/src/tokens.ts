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

/**
 * Group colours for the Focus ring (sources grouped by account, organisation, project or tag), per
 * theme and per colour strength. The same ten hue families in every set, in this order: slate blue,
 * ochre, teal, plum, sage, copper, indigo, olive, steel gray, rose-taupe. None a saturated red or
 * green, so they never read as error or success or compete with the logo. Used for dots, arcs, item
 * rules, the legend and hover lines; never for text or backgrounds.
 *
 *  - light  subtle: soft, airy pastels.  vivid: the same hues, clearly stronger, not neon (≥3.3:1 on the page)
 *  - muted  subtle: grayscale with gentle tan, gold, navy and sage.  vivid: dusty navy, ochre, teal-gray… (≥4.3:1)
 *  - dark   subtle: deeper, slightly desaturated tones (≥4.8:1).  vivid: lighter and stronger (≥7.4:1)
 * Subtle pastels on light pages sit below 3:1 by design; the ring adds a hairline outline to each dot
 * in that case, and colour is never the only cue (the group is named in the legend, on hover and in
 * the overlay).
 */
export const GROUP_PALETTES = {
  light: {
    subtle: ['#a9bedb', '#e0c48a', '#9fcfcb', '#d3b0cf', '#b5cfa6', '#ddb39b', '#b8b7e3', '#cfcf95', '#b9c1c9', '#e2b8c2'],
    vivid: ['#3f6fb0', '#b07d14', '#2f8a85', '#93508c', '#568a3f', '#a35a30', '#5552b8', '#727318', '#5e6f80', '#a35a72'],
  },
  muted: {
    subtle: ['#9aa3b5', '#c8b48a', '#a9b5a8', '#b3a8b3', '#b8ad9c', '#a7b3b8', '#8e96ab', '#b5b39a', '#a3a3a3', '#b9a5a5'],
    vivid: ['#3e5376', '#8d6f2b', '#4f7472', '#76637a', '#617558', '#856048', '#5a5f8f', '#6b6b3c', '#66707a', '#86666e'],
  },
  dark: {
    subtle: ['#6f86a8', '#a88a52', '#5f9590', '#9a7896', '#7d9670', '#a37c66', '#8180b0', '#929154', '#828c96', '#a8828e'],
    vivid: ['#8eaad4', '#d6aa5c', '#7fbfb9', '#c497bf', '#9fbf8c', '#cf9a78', '#a3a2e0', '#b8b86a', '#a4adb6', '#d4a3b1'],
  },
} as const satisfies Record<keyof typeof THEMES, Record<'subtle' | 'vivid', readonly string[]>>

/** How strong accent colours are, independent of theme. Subtle is the default. */
export type ColorStrength = 'subtle' | 'vivid'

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

/** Subtle is the default (no attribute); vivid applies with data-color-strength="vivid" on the root */
const groups = (sel: string, name: keyof typeof GROUP_PALETTES) => {
  const vars = (strength: ColorStrength) => GROUP_PALETTES[name][strength].map((v, i) => `--group-${i}:${v}`).join(';')
  const vivid = sel.replace(':root', ':root[data-color-strength="vivid"]')
  return `${sel}{${vars('subtle')};--group-none:${THEMES[name].line}}${vivid}{${vars('vivid')}}`
}

const kebab = (s: string) => s.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)

/** CSS custom properties for every theme, keyed off `data-theme` on the root element. */
export function themeCss(): string {
  const block = (sel: string, c: ThemeColors) =>
    `${sel}{${Object.entries(c).map(([k, v]) => `--${kebab(k)}:${v}`).join(';')};color-scheme:${sel.includes('dark') ? 'dark' : 'light'}}`
  return [
    block(':root', THEMES.light),
    `@media (prefers-color-scheme: dark){${block(':root:not([data-theme])', THEMES.dark)}}`,
    ...Object.entries(THEMES).map(([name, c]) => block(`:root[data-theme="${name}"]`, c)),
    // Focus ring group colours, per theme
    groups(':root', 'light'),
    `@media (prefers-color-scheme: dark){${groups(':root:not([data-theme])', 'dark')}}`,
    ...(Object.keys(GROUP_PALETTES) as (keyof typeof GROUP_PALETTES)[]).map((name) => groups(`:root[data-theme="${name}"]`, name)),
  ].join('\n')
}
