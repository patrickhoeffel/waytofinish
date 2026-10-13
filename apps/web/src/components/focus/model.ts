import type { FocusGrouping, FocusItem, FocusLane, FocusQueue, FocusRing, FocusView } from '@weftotum/schema'
import { assignGroupColors, groupColorVar } from '@weftotum/ui-core'

export type Lane = Exclude<FocusLane, 'skip'>
export const LANES: { id: Lane; label: string; hint: string }[] = [
  { id: 'now', label: 'Now', hint: 'Urgent and important' },
  { id: 'reply', label: 'Reply', hint: 'Someone is waiting on you' },
  { id: 'do', label: 'Do', hint: 'Tasks, prep, follow-ups, meetings today' },
  { id: 'read', label: 'Read', hint: 'Worth reading, nothing to do' },
  { id: 'glance', label: 'Glance', hint: 'Skim if you have a minute' },
]
export const GROUPINGS: { value: FocusGrouping; label: string }[] = [
  { value: 'system', label: 'Source' },
  { value: 'person', label: 'Person' },
  { value: 'project', label: 'Project' },
  { value: 'tag', label: 'Tag' },
]

/** The two squelch dials: items below either floor leave the lanes (but stay in their source) */
export type Squelch = { importance: number; urgency: number }
export const passes = (i: FocusItem, s: Squelch) => i.importance >= s.importance && i.urgency >= s.urgency

export type LaneView = { lane: Lane; items: FocusItem[]; below: number }
export function lanesOf(view: FocusView | null, s: Squelch): LaneView[] {
  return LANES.map(({ id }) => {
    const all = (view?.items ?? []).filter((i) => i.lane === id)
    const items = all.filter((i) => passes(i, s))
    return { lane: id, items, below: all.length - items.length }
  })
}

/** Colour slot per group of the current ring, and helpers to colour items by their queue's group */
export function colorsFor(ring: FocusRing | undefined) {
  const slots = assignGroupColors((ring?.groups ?? []).map((g) => g.key))
  const queueById = new Map((ring?.queues ?? []).map((q) => [q.id, q]))
  const groupLabel = new Map((ring?.groups ?? []).map((g) => [g.key, g.label]))
  const queueOf = (item: FocusItem, grouping: FocusGrouping): FocusQueue | null => {
    const id = item.queues[grouping]
    return id ? queueById.get(id) ?? null : null
  }
  return {
    slots,
    queueById,
    groupLabel,
    queueOf,
    /** CSS colour for a group key */
    groupColor: (key: string | undefined) => groupColorVar(key ? slots.get(key) : undefined),
    /** An item's colour: the group its queue sits in under the current grouping (its primary group) */
    itemColor: (item: FocusItem, grouping: FocusGrouping) => {
      const q = queueOf(item, grouping)
      return groupColorVar(q ? slots.get(q.groupKey) : undefined)
    },
    /** "Mail · pat@example.com" for an item, for the hover and the overlay (colour is never the only cue) */
    itemOrigin: (item: FocusItem, grouping: FocusGrouping) => {
      const q = queueOf(item, grouping)
      if (!q) return null
      const g = groupLabel.get(q.groupKey)
      return g && g !== q.label ? `${q.label} · ${g}` : q.label
    },
  }
}

export type Dot = { queue: FocusQueue; x: number; y: number; r: number; angle: number }
export type Arc = { key: string; label: string; full: string; a0: number; a1: number; lx: number; ly: number; anchor: 'start' | 'middle' | 'end' }

/** Arc labels stay short (the legend and hover carry the full name): "patrick.hoeffel@gmail.com" → "patrick.hoeffel@gmail…" */
export const shortLabel = (s: string, max = 24) => (s.length > max ? `${s.slice(0, max - 1)}…` : s)

/**
 * Places the queues around an ellipse: groups take contiguous spans (proportional to how many queues
 * they hold, with a small gap between groups), starting at the top and going clockwise.
 */
export function layoutRing(ring: FocusRing | undefined, cx: number, cy: number, rx: number, ry: number): { dots: Dot[]; arcs: Arc[] } {
  if (!ring || ring.queues.length === 0) return { dots: [], arcs: [] }
  const groups = ring.groups.filter((g) => ring.queues.some((q) => q.groupKey === g.key))
  const gap = groups.length > 1 ? Math.min(0.12, (Math.PI * 2 * 0.25) / groups.length) : 0
  const free = Math.PI * 2 - gap * groups.length
  const total = ring.queues.length
  const at = (a: number) => ({ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) })
  const maxVol = Math.max(1, ...ring.queues.map((q) => q.volume7d))
  const radius = (v: number) => 4 + 11 * (Math.log2(1 + v) / Math.log2(1 + maxVol))
  const dots: Dot[] = [], arcs: Arc[] = []
  let a = -Math.PI / 2 + gap / 2
  for (const g of groups) {
    const qs = ring.queues.filter((q) => q.groupKey === g.key)
    const span = (free * qs.length) / total
    qs.forEach((q, i) => {
      const angle = a + span * ((i + 0.5) / qs.length)
      dots.push({ queue: q, ...at(angle), r: radius(q.volume7d), angle })
    })
    const mid = a + span / 2
    const lp = { x: cx + (rx + 34) * Math.cos(mid), y: cy + (ry + 30) * Math.sin(mid) }
    const c = Math.cos(mid)
    const anchor = Math.abs(c) < 0.3 ? 'middle' : c > 0 ? 'start' : 'end'
    const label = shortLabel(g.label)
    // Keep the label inside the stage: about 6.2px per character at 11px
    const w = label.length * 6.2, minX = 8, maxX = cx * 2 - 8
    const lx = anchor === 'start' ? Math.min(lp.x, maxX - w) : anchor === 'end' ? Math.max(lp.x, minX + w) : Math.max(minX + w / 2, Math.min(maxX - w / 2, lp.x))
    arcs.push({ key: g.key, label, full: g.label, a0: a, a1: a + span, lx, ly: lp.y, anchor })
    a += span + gap
  }
  return { dots, arcs }
}

/** SVG path for an arc of the ellipse, slightly outside the dots */
export function arcPath(cx: number, cy: number, rx: number, ry: number, a0: number, a1: number): string {
  const steps = Math.max(2, Math.ceil(((a1 - a0) / (Math.PI * 2)) * 72))
  const pts: string[] = []
  for (let i = 0; i <= steps; i++) {
    const t = a0 + ((a1 - a0) * i) / steps
    pts.push(`${(cx + rx * Math.cos(t)).toFixed(1)},${(cy + ry * Math.sin(t)).toFixed(1)}`)
  }
  return `M${pts.join(' L')}`
}

/** A gentle curve from a list item to its source dot, bowing toward the centre */
export function linkPath(x1: number, y1: number, x2: number, y2: number, cx: number, cy: number): string {
  const mx = (x1 + x2) / 2, my = (y1 + y2) / 2
  const kx = mx + (cx - mx) * 0.35, ky = my + (cy - my) * 0.35
  return `M${x1.toFixed(1)},${y1.toFixed(1)} Q${kx.toFixed(1)},${ky.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}`
}

export const LANE_LABEL: Record<FocusLane, string> = { now: 'Now', reply: 'Reply', do: 'Do', read: 'Read', glance: 'Glance', skip: 'Filtered out' }
