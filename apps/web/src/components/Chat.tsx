import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { CHAT_MAX_CHARS, type ChatEvent, type ChatMemoryView, type ChatMessageView, type ChatThreadView } from '@weftotum/schema'
import { ApiError } from '@weftotum/ui-core'
import { api } from '../api'
import { Icon } from './Icon'
import { Markdown } from './markdown'
import { usePreferences } from './preferences'

const errText = (e: unknown) => {
  if (e instanceof ApiError) {
    const body = e.message.replace(/^API \d+: /, '')
    try { return (JSON.parse(body) as { error?: string }).error ?? body } catch { return body }
  }
  return e instanceof Error ? e.message : String(e)
}

const STARTERS = ["What's on my plate today?", 'Help me prep for my next meeting', 'Draft a polite follow-up']
const LAST_THREAD = 'weftotum.chat.thread'

/** A message on screen: saved ones from the server, plus the reply being streamed */
type Shown = ChatMessageView & {
  pending?: boolean
  status?: string | null
  memories?: { id: string; content: string; undone?: boolean }[]
  tasks?: { id: string; title: string }[]
}

/**
 * The assistant in the right-hand column: a thread picker, the conversation, and a composer.
 * Replies stream in; Stop cancels. Guardrails run on the server (see the Chat section in
 * docs/ARCHITECTURE.md); the client only renders what comes back, as safe Markdown.
 */
export function ChatPanel({ selectedTask, onShowTask, onTasksChanged }: {
  selectedTask: { id: string; title: string } | null
  onShowTask: () => void
  onTasksChanged: () => void
}) {
  const [threads, setThreads] = useState<ChatThreadView[] | null>(null)
  const [threadId, setThreadId] = useState<string | null>(() => { try { return localStorage.getItem(LAST_THREAD) } catch { return null } })
  const [messages, setMessages] = useState<Shown[]>([])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const abort = useRef<AbortController | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const stick = useRef(true)

  const loadThreads = () => api.chat.threads().then((t) => {
    setThreads(t)
    // A remembered thread that no longer exists falls back to none
    setThreadId((cur) => (cur && t.some((x) => x.id === cur) ? cur : null))
  }, (e) => { setThreads([]); setError(errText(e)) })
  useEffect(() => { void loadThreads() }, [])
  useEffect(() => {
    try { if (threadId) localStorage.setItem(LAST_THREAD, threadId); else localStorage.removeItem(LAST_THREAD) } catch { /* convenience only */ }
    if (!threadId) { setMessages([]); return }
    if (busy) return
    api.chat.messages(threadId).then(setMessages, (e) => setError(errText(e)))
  }, [threadId])

  // Follow the reply as it streams, unless the reader has scrolled up
  useEffect(() => {
    const el = listRef.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [messages])
  const onScroll = () => {
    const el = listRef.current
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
  }

  // Composer grows with its text, up to about six lines
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`
  }, [draft])

  const patchPending = (f: (m: Shown) => Shown) => setMessages((list) => list.map((m) => (m.pending ? f(m) : m)))

  async function send(text: string) {
    const content = text.trim()
    if (!content || busy) return
    if (content.length > CHAT_MAX_CHARS) { setError(`Messages are limited to ${CHAT_MAX_CHARS} characters.`); return }
    setError(null)
    setBusy(true)
    stick.current = true
    let id = threadId
    try {
      if (!id) {
        const t = await api.chat.createThread()
        id = t.id
        setThreads((list) => [t, ...(list ?? [])])
        setThreadId(t.id)
      }
      const now = new Date().toISOString()
      const tempUser: Shown = { id: `u-${now}`, role: 'user', content, blocked: false, createdAt: now }
      const tempReply: Shown = { id: `a-${now}`, role: 'assistant', content: '', blocked: false, createdAt: now, pending: true, status: null, memories: [], tasks: [] }
      setMessages((list) => [...list, tempUser, tempReply])
      setDraft('')
      const controller = new AbortController()
      abort.current = controller
      let proposed = false
      await api.chat.send(id, content, {
        signal: controller.signal,
        onEvent: (e: ChatEvent) => {
          switch (e.type) {
            case 'start':
              setMessages((list) => list.map((m) => (m.id === tempUser.id ? { ...m, id: e.userMessageId, blocked: e.blocked } : m)))
              break
            case 'text': patchPending((m) => ({ ...m, content: m.content + e.text, status: null })); break
            case 'status': patchPending((m) => ({ ...m, status: e.text })); break
            case 'replace': patchPending((m) => ({ ...m, content: e.text, blocked: e.reason !== 'mask' })); break
            case 'memory': patchPending((m) => ({ ...m, memories: [...(m.memories ?? []), e.memory] })); break
            case 'task': proposed = true; patchPending((m) => ({ ...m, tasks: [...(m.tasks ?? []), e.task] })); break
            case 'error': setError(e.error); break
            case 'done':
              patchPending((m) => ({ ...m, id: e.messageId, pending: false, status: null }))
              setThreads((list) => (list ?? []).map((t) => (t.id === id ? { ...t, title: e.title, updatedAt: new Date().toISOString() } : t)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)))
              break
          }
        },
      })
      if (proposed) onTasksChanged()
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) {
        setError(errText(e))
        // A refusal before streaming (limits): put the text back so nothing is lost
        setMessages((list) => list.filter((m) => !(m.pending && !m.content) && !(m.id.startsWith('u-') && m.content === content)))
        setDraft((d) => d || content)
      }
    } finally {
      patchPending((m) => ({ ...m, pending: false, status: null, content: m.content || '(stopped)' }))
      abort.current = null
      setBusy(false)
      inputRef.current?.focus()
    }
  }

  const stop = () => abort.current?.abort()
  const keys = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(draft) }
  }
  const undoMemory = async (memId: string) => {
    try {
      await api.chat.forget(memId)
      setMessages((list) => list.map((m) => ({ ...m, memories: m.memories?.map((x) => (x.id === memId ? { ...x, undone: true } : x)) })))
    } catch (e) { setError(errText(e)) }
  }
  const remove = async () => {
    if (!threadId) return
    try { await api.chat.deleteThread(threadId); setThreads((list) => (list ?? []).filter((t) => t.id !== threadId)); setThreadId(null) } catch (e) { setError(errText(e)) }
  }

  const near = draft.length > CHAT_MAX_CHARS - 500
  return (
    <div className="chat" aria-label="Chat">
      <div className="chat-bar row">
        <select aria-label="Chat" value={threadId ?? ''} onChange={(e) => setThreadId(e.target.value || null)} disabled={busy}>
          <option value="">New chat</option>
          {(threads ?? []).map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
        </select>
        <button className="icon" aria-label="New chat" title="New chat" onClick={() => setThreadId(null)} disabled={busy || !threadId}><Icon name="edit" size={14} /></button>
        {threadId && <button className="icon danger" aria-label="Delete this chat" title="Delete this chat" onClick={() => void remove()} disabled={busy}><Icon name="trash" size={14} /></button>}
        {selectedTask && (
          <button className="link small truncate chat-back" onClick={onShowTask} title={`Back to ${selectedTask.title}`}>Back to task: {selectedTask.title}</button>
        )}
      </div>

      <div className="chat-list" ref={listRef} onScroll={onScroll} aria-live="polite">
        {messages.length === 0 && (
          <div className="chat-empty">
            <p className="muted small">Ask about your tasks, meetings and projects. I can look things up and propose tasks; I never send anything for you.</p>
            <div className="chat-starters">
              {STARTERS.map((s) => <button key={s} className="small" onClick={() => void send(s)} disabled={busy}>{s}</button>)}
            </div>
          </div>
        )}
        {messages.map((m) => <Bubble key={m.id} m={m} onUndo={(id) => void undoMemory(id)} />)}
      </div>

      {error && <p className="small alert chat-error" role="alert">{error}</p>}
      <form className="chat-composer" onSubmit={(e) => { e.preventDefault(); void send(draft) }}>
        <textarea ref={inputRef} rows={1} aria-label="Message the assistant" placeholder="Message the assistant" value={draft} maxLength={CHAT_MAX_CHARS + 200}
          onChange={(e) => setDraft(e.target.value)} onKeyDown={keys} />
        {busy
          ? <button type="button" className="icon" aria-label="Stop" title="Stop" onClick={stop}><Icon name="stop" size={14} /></button>
          : <button type="submit" className="icon primary" aria-label="Send" title="Send (Enter)" disabled={!draft.trim() || draft.length > CHAT_MAX_CHARS}><Icon name="send" size={14} /></button>}
      </form>
      {near && <div className={`small chat-count${draft.length > CHAT_MAX_CHARS ? ' alert' : ' muted'}`}>{draft.length} / {CHAT_MAX_CHARS}</div>}
    </div>
  )
}

function Bubble({ m, onUndo }: { m: Shown; onUndo: (id: string) => void }) {
  const [copied, setCopied] = useState(false)
  const copy = () => { void navigator.clipboard?.writeText(m.content).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) }, () => {}) }
  if (m.role === 'user') {
    return (
      <div className={`chat-msg user${m.blocked ? ' blocked' : ''}`}>
        <div className="chat-text">{m.content}</div>
        {m.blocked && <div className="small muted">Not sent to the assistant</div>}
      </div>
    )
  }
  return (
    <div className={`chat-msg assistant${m.pending ? ' pending' : ''}`}>
      {m.content ? <Markdown text={m.content} /> : m.pending && <span className="muted small chat-thinking">Thinking…</span>}
      {m.status && <div className="small muted chat-status" role="status">{m.status}</div>}
      {m.memories?.map((x) => (
        <div key={x.id} className="chat-chip small">
          {x.undone ? <span className="muted">Forgotten</span> : <><Icon name="check" size={12} /> <span className="truncate">Remembered: {x.content}</span> <button className="link small" onClick={() => onUndo(x.id)}>Undo</button></>}
        </div>
      ))}
      {m.tasks?.map((t) => <div key={t.id} className="chat-chip small"><Icon name="tasks" size={12} /> <span className="truncate">Proposed: {t.title}</span> <span className="muted">in your task list</span></div>)}
      {!m.pending && m.content && !m.blocked && (
        <div className="chat-actions"><button className="link small" onClick={copy} aria-label="Copy reply">{copied ? 'Copied' : 'Copy'}</button></div>
      )}
    </div>
  )
}

/** Settings › Chat: the memory switch and everything the assistant remembers */
export function ChatSettingsSection() {
  const { prefs, loaded, set } = usePreferences()
  const [memories, setMemories] = useState<ChatMemoryView[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState(false)
  const load = () => api.chat.memories().then(setMemories, (e) => { setMemories([]); setError(errText(e)) })
  useEffect(() => { void load() }, [])
  const forget = (id: string) => api.chat.forget(id).then(load, (e) => setError(errText(e)))
  const forgetAll = () => api.chat.forgetAll().then(() => { setConfirm(false); void load() }, (e) => setError(errText(e)))
  return (
    <div className="settings">
      <h2 id="chat-heading">Chat</h2>
      <p className="muted small">The assistant in the Workspace column. It can look up your tasks, meetings and projects and propose tasks for you to accept. It never sends messages or changes anything else.</p>
      {error && <p className="alert small" role="alert">{error}</p>}
      <div className="card" role="group" aria-labelledby="chat-memory-heading">
        <h3 id="chat-memory-heading">Memory</h3>
        <label className="pref">
          <input type="checkbox" role="switch" checked={prefs.chatMemory} disabled={!loaded} onChange={(e) => { setError(null); set({ chatMemory: e.target.checked }).catch((err) => setError(errText(err))) }} />
          <span className="pref-text">
            <span className="strong">Remember things across chats</span>
            <span className="muted small">When on, the assistant can save short facts and preferences you share, and uses them in later chats. When off, it saves nothing and ignores what is saved below.</span>
          </span>
        </label>
        <ul className="memory-list">
          {memories?.map((m) => (
            <li key={m.id} className="row">
              <span className="truncate" title={m.content}>{m.content}</span>
              <span className="spacer" />
              <button className="icon danger" aria-label={`Forget ${m.content}`} title="Forget" onClick={() => void forget(m.id)}><Icon name="x" size={12} /></button>
            </li>
          ))}
          {memories?.length === 0 && <li className="muted small">Nothing remembered yet.</li>}
        </ul>
        {!!memories?.length && (confirm
          ? <span className="row"><span className="small">Forget all {memories.length}?</span><button onClick={() => setConfirm(false)}>Cancel</button><button className="danger-outline" onClick={() => void forgetAll()}>Forget everything</button></span>
          : <button className="danger-outline" onClick={() => (prefs.confirmDelete ? setConfirm(true) : void forgetAll())}>Forget everything</button>)}
      </div>
    </div>
  )
}
