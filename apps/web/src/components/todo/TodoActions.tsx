import type { ReactElement } from 'react'
import type { TodoItem } from '@weftotum/schema'
import { VERB_LABEL } from './TodoList'

/**
 * What finishing an item means. A meeting that hasn't started can't be "done": checking it off says
 * you won't attend, so a stray click on next week's meeting reads as what it does.
 */
export function doneLabel(item: TodoItem, now = Date.now()): string {
  if (item.verb === 'attend' && new Date(item.at).getTime() > now) return 'Not attending'
  return item.verb === 'read' ? 'Done reading' : item.verb === 'reply' ? 'No reply needed' : 'Done'
}

export type TodoAction = 'read' | 'no_reply' | 'done' | 'later' | 'accept' | 'dismiss' | 'make_task' | 'draft_nudge' | 'join'

/**
 * The bottom of the Workspace for the selected to-do item: the buttons that finish it, by verb.
 * Reply's primary action is the composer's Send, above; here it is "No reply needed".
 */
export function TodoActions({ item, busy, onAction }: { item: TodoItem; busy: boolean; onAction: (a: TodoAction) => void }) {
  const b = (a: TodoAction, label: string, primary = false) => (
    <button key={a} className={primary ? 'primary' : undefined} disabled={busy} onClick={() => onAction(a)}>{label}</button>
  )
  let buttons: ReactElement[]
  if (item.suggested) buttons = [b('accept', 'Accept', true), b('dismiss', 'Dismiss')]
  else if (item.verb === 'read') buttons = [b('read', 'Done reading', true), b('make_task', 'Make a task')]
  else if (item.verb === 'reply') buttons = [b('no_reply', 'No reply needed')]
  else if (item.verb === 'attend') buttons = [...(item.joinUrl ? [b('join', 'Join', true)] : []), b('done', doneLabel(item), !item.joinUrl)]
  else if (item.verb === 'nudge') buttons = [b('draft_nudge', 'Draft a nudge', true), b('done', 'Done')]
  else buttons = [b('done', 'Done', true), b('later', 'Later')]
  return (
    <div className="todo-actions" role="group" aria-label={`Finish: ${item.title}`}>
      <span className={`verb-tag verb-${item.verb}`}>{VERB_LABEL[item.verb]}</span>
      <span className="todo-actions-title truncate" title={item.title}>{item.title}</span>
      <span className="spacer" />
      {item.verb === 'reply' && <span className="muted small">Send above when ready</span>}
      {buttons}
    </div>
  )
}

/** A brief "Done · Undo" after a disposition */
export function UndoToast({ text, onUndo, onClose }: { text: string; onUndo: () => void; onClose: () => void }) {
  return (
    <div className="undo-toast" role="status">
      <span>{text}</span>
      <button className="small" onClick={onUndo}>Undo</button>
      <button className="icon" aria-label="Dismiss" onClick={onClose}>×</button>
    </div>
  )
}
