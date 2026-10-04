import { describe, expect, it } from 'vitest'
import { THEMES } from './tokens'

const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}
const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05) }

describe.each(Object.entries(THEMES))('%s theme meets WCAG AA', (_, c) => {
  it.each([
    ['ink on bg', c.ink, c.bg, 4.5],
    ['ink on surface', c.ink, c.surface, 4.5],
    ['ink on highlight', c.ink, c.highlight, 4.5],
    ['muted on surface', c.muted, c.surface, 4.5],
    ['muted on bg', c.muted, c.bg, 4.5],
    ['onAccent on accent', c.onAccent, c.accent, 4.5],
    ['accent as link on bg', c.accent, c.bg, 4.5],
    ['danger on surface', c.danger, c.surface, 4.5],
    ['ok on surface', c.ok, c.surface, 4.5],
  ])('%s', (_, fg, bg, min) => {
    expect(contrast(fg, bg)).toBeGreaterThanOrEqual(min)
  })
})
