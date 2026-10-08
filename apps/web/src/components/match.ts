import type { CommitmentView } from '@weftotum/schema'

/** Lowercase, accents folded, so "Cafe" finds "Café". */
export const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/** Terms from the filter box: words, or "quoted phrases". Every term must match. */
export function parseTerms(q: string): string[] {
  const out: string[] = []
  for (const m of fold(q).matchAll(/"([^"]+)"|(\S+)/g)) {
    const t = (m[1] ?? m[2] ?? '').trim()
    if (t) out.push(t)
  }
  return out
}

const KIND_WORDS: Record<string, string> = { meeting: 'meeting', prep: 'prep', followup: 'follow-up followup' }

/** Everything a person might type to find a task, in one folded string. */
export function haystack(t: CommitmentView): string {
  return fold([
    t.title, t.summary, t.source?.label, t.source?.slug, t.project, t.meetingTitle, t.regarding?.title,
    ...(t.checklist ?? []).map((i) => i.label), t.kind ? KIND_WORDS[t.kind] : null,
  ].filter(Boolean).join('\n'))
}

export const matchesTerms = (t: CommitmentView, terms: string[]) => {
  if (terms.length === 0) return true
  const h = haystack(t)
  return terms.every((term) => h.includes(term))
}
