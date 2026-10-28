/**
 * Colours for the groups around the Focus ring. A small fixed palette of muted, distinct hues
 * (CSS tokens --group-0 … --group-9, tuned per theme). Each group key hashes to a preferred slot,
 * so a group keeps its colour across reloads and refreshes. Collisions among the groups on screen
 * move to the next free slot, in a fixed order (by hash, then key), so the same set of groups always
 * gets the same colours. With more groups than colours, slots are reused, least used first.
 */
export const GROUP_PALETTE_SIZE = 10

/** FNV-1a: small, fast and stable across runs and platforms */
export function hashKey(key: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return h >>> 0
}

export function assignGroupColors(keys: string[], size = GROUP_PALETTE_SIZE): Map<string, number> {
  const unique = [...new Set(keys)].sort((a, b) => hashKey(a) - hashKey(b) || a.localeCompare(b))
  const out = new Map<string, number>()
  const used = new Array<number>(size).fill(0)
  for (const k of unique) {
    const want = hashKey(k) % size
    let slot = -1
    for (let i = 0; i < size; i++) { const s = (want + i) % size; if (used[s] === 0) { slot = s; break } }
    if (slot < 0) slot = used.indexOf(Math.min(...used))
    used[slot]!++
    out.set(k, slot)
  }
  return out
}

/** The CSS custom property for a palette slot */
export const groupColorVar = (slot: number | undefined) => (slot === undefined ? 'var(--group-none)' : `var(--group-${slot})`)
