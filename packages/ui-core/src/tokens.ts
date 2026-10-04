/** Design tokens shared by every front end. Warm, crafted, instrument-like rather than loud. */
export const tokens = {
  color: {
    light: { bg: '#faf7f2', surface: '#ffffff', ink: '#1f1a17', muted: '#6b625b', accent: '#8a4b2f', line: '#e6ded4', danger: '#a63d2f', ok: '#3f7a4e' },
    dark: { bg: '#17140f', surface: '#211d18', ink: '#f1ebe3', muted: '#a79c91', accent: '#d08a63', line: '#342d26', danger: '#e07a6c', ok: '#7fbf8e' },
  },
  radius: { sm: 6, md: 10, lg: 16 },
  space: { xs: 4, sm: 8, md: 16, lg: 24, xl: 40 },
  font: { body: 'Inter, system-ui, -apple-system, sans-serif', mono: 'ui-monospace, SFMono-Regular, Menlo, monospace' },
} as const
