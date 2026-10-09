import type { ReactNode } from 'react'

/**
 * A small, safe Markdown renderer for chat replies. It builds React elements only (React escapes all
 * text), never HTML strings, so nothing in a reply can inject markup or script. Supported: paragraphs,
 * line breaks, - / * / 1. lists, ``` code blocks, `inline code`, **bold**, *italic* / _italic_, and
 * [links](https://…) or bare URLs. Links must be http(s) or mailto and open in a new tab without opener.
 */
export function Markdown({ text }: { text: string }) {
  return <div className="md">{blocks(text)}</div>
}

const SAFE_URL = /^(https?:\/\/|mailto:)[^\s<>"']+$/i

function blocks(text: string): ReactNode[] {
  const out: ReactNode[] = []
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  let i = 0
  let key = 0
  while (i < lines.length) {
    const line = lines[i]!
    // Code block
    if (/^\s*```/.test(line)) {
      const body: string[] = []
      i++
      while (i < lines.length && !/^\s*```/.test(lines[i]!)) body.push(lines[i++]!)
      i++ // closing fence (or end)
      out.push(<pre key={key++}><code>{body.join('\n')}</code></pre>)
      continue
    }
    // List: consecutive bullet or numbered lines
    const bullet = /^\s*[-*•]\s+(.*)$/
    const numbered = /^\s*\d+[.)]\s+(.*)$/
    if (bullet.test(line) || numbered.test(line)) {
      const ordered = numbered.test(line) && !bullet.test(line)
      const re = ordered ? numbered : bullet
      const items: string[] = []
      while (i < lines.length && re.test(lines[i]!)) items.push(lines[i++]!.replace(re, '$1'))
      const children = items.map((it, n) => <li key={n}>{inline(it)}</li>)
      out.push(ordered ? <ol key={key++}>{children}</ol> : <ul key={key++}>{children}</ul>)
      continue
    }
    if (!line.trim()) { i++; continue }
    // Paragraph: until a blank line or another block starts
    const para: string[] = []
    while (i < lines.length && lines[i]!.trim() && !/^\s*```/.test(lines[i]!) && !bullet.test(lines[i]!) && !numbered.test(lines[i]!)) para.push(lines[i++]!)
    out.push(<p key={key++}>{para.flatMap((l, n) => (n ? [<br key={`b${n}`} />, ...inline(l, `l${n}`)] : inline(l, `l${n}`)))}</p>)
  }
  return out
}

/** Inline spans: code first (its content is literal), then links, bold, italics. */
export function inline(s: string, prefix = 'i'): ReactNode[] {
  const out: ReactNode[] = []
  const re = /(`[^`\n]+`)|(\[[^\]\n]+\]\([^)\s]+\))|(\*\*[^*\n]+\*\*)|(__[^_\n]+__)|(\*[^*\n]+\*)|(\b_[^_\n]+_\b)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g
  let last = 0
  let n = 0
  for (const m of s.matchAll(re)) {
    const at = m.index ?? 0
    if (at > last) out.push(s.slice(last, at))
    const k = `${prefix}-${n++}`
    const [tok] = m
    if (m[1]) out.push(<code key={k}>{tok.slice(1, -1)}</code>)
    else if (m[2]) {
      const label = tok.slice(1, tok.indexOf(']('))
      const url = tok.slice(tok.indexOf('](') + 2, -1)
      out.push(SAFE_URL.test(url) ? <a key={k} href={url} target="_blank" rel="noopener noreferrer">{inline(label, k)}</a> : `${label} (${url})`)
    } else if (m[3] || m[4]) out.push(<strong key={k}>{inline(tok.slice(2, -2), k)}</strong>)
    else if (m[5] || m[6]) out.push(<em key={k}>{inline(tok.slice(1, -1), k)}</em>)
    else if (m[7]) out.push(SAFE_URL.test(tok) ? <a key={k} href={tok} target="_blank" rel="noopener noreferrer">{tok}</a> : tok)
    last = at + tok.length
  }
  if (last < s.length) out.push(s.slice(last))
  return out
}
