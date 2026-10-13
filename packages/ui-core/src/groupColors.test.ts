import { describe, expect, it } from 'vitest'
import { GROUP_PALETTE_SIZE, assignGroupColors, hashKey } from './groupColors'

describe('group colours', () => {
  it('a group key always gets the same colour, whatever order the groups arrive in', () => {
    const keys = ['acct:pat@example.com', 'acct:pat@work.test', 'acct:you', 'dom:example.test']
    const a = assignGroupColors(keys), b = assignGroupColors([...keys].reverse())
    for (const k of keys) expect(a.get(k)).toBe(b.get(k))
    expect(hashKey('acct:you')).toBe(hashKey('acct:you'))
  })
  it('visible groups get distinct colours while there are enough', () => {
    const keys = Array.from({ length: GROUP_PALETTE_SIZE }, (_, i) => `project:${i}`)
    expect(new Set(assignGroupColors(keys).values()).size).toBe(GROUP_PALETTE_SIZE)
  })
  it('beyond the palette, colours are reused evenly', () => {
    const m = assignGroupColors(Array.from({ length: 25 }, (_, i) => `tag:${i}`))
    const counts = new Array(GROUP_PALETTE_SIZE).fill(0)
    for (const s of m.values()) counts[s]++
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1)
  })
})
