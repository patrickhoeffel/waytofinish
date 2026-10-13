import { TaskboardRules, type TaskboardRuleSet } from '@weftotum/schema'

/**
 * Taskboard rule matching. A board is a lens over the one graph: an item is on a board when it
 * matches at least one include rule and no exclude rule. A board with no include rules shows
 * nothing (it is waiting for its first rule), rather than everything. Items on no board are Unsorted.
 */
export type ItemKeys = { sources: string[]; tags: string[]; projects: string[]; people: string[] }
export type BoardRules = { id: string; rules: TaskboardRules }

export const EMPTY_RULES: TaskboardRules = {
  include: { sourceIds: [], tagIds: [], projectIds: [], personIds: [] },
  exclude: { sourceIds: [], tagIds: [], projectIds: [], personIds: [] },
}

/** Stored rules, made whole (missing lists become empty; anything invalid becomes no rules) */
export function normalizeRules(raw: unknown): TaskboardRules {
  const r = TaskboardRules.safeParse(raw ?? {})
  return r.success ? r.data : EMPTY_RULES
}

const hits = (keys: ItemKeys, set: TaskboardRuleSet) =>
  set.sourceIds.some((id) => keys.sources.includes(id)) ||
  set.tagIds.some((id) => keys.tags.includes(id)) ||
  set.projectIds.some((id) => keys.projects.includes(id)) ||
  set.personIds.some((id) => keys.people.includes(id))

export const hasIncludes = (r: TaskboardRules) =>
  r.include.sourceIds.length + r.include.tagIds.length + r.include.projectIds.length + r.include.personIds.length > 0

export function matchesBoard(keys: ItemKeys, rules: TaskboardRules): boolean {
  return hasIncludes(rules) && hits(keys, rules.include) && !hits(keys, rules.exclude)
}

/** The boards an item is on, in board order */
export function boardsForItem(keys: ItemKeys, boards: BoardRules[]): string[] {
  return boards.filter((b) => matchesBoard(keys, b.rules)).map((b) => b.id)
}

/** Whether an item is shown under a lens: "all", "unsorted", or a board id */
export function onLens(itemBoards: string[], lens: string): boolean {
  if (lens === 'all') return true
  if (lens === 'unsorted') return itemBoards.length === 0
  return itemBoards.includes(lens)
}
