import { describe, expect, it } from 'vitest'
import { EMPTY_RULES, boardsForItem, matchesBoard, normalizeRules, onLens, type ItemKeys } from './taskboard-rules'

const keys = (o: Partial<ItemKeys> = {}): ItemKeys => ({ sources: [], tags: [], projects: [], people: [], ...o })
const rules = (include: Partial<typeof EMPTY_RULES.include> = {}, exclude: Partial<typeof EMPTY_RULES.exclude> = {}) => ({
  include: { ...EMPTY_RULES.include, ...include }, exclude: { ...EMPTY_RULES.exclude, ...exclude },
})

describe('Taskboard rules', () => {
  it('an item is on a board when any include matches and no exclude does', () => {
    const home = rules({ sourceIds: ['conn:gmail-home'], tagIds: ['tag-personal'] }, { personIds: ['person-boss'] })
    expect(matchesBoard(keys({ sources: ['mail:gmail-home', 'conn:gmail-home'] }), home)).toBe(true)
    expect(matchesBoard(keys({ tags: ['tag-personal'] }), home)).toBe(true)
    // Home excludes work senders, even on the home account
    expect(matchesBoard(keys({ sources: ['conn:gmail-home'], people: ['person-boss'] }), home)).toBe(false)
    expect(matchesBoard(keys({ sources: ['conn:gmail-work'] }), home)).toBe(false)
  })
  it('a board with no include rules shows nothing yet', () => {
    expect(matchesBoard(keys({ sources: ['conn:any'] }), EMPTY_RULES)).toBe(false)
    expect(matchesBoard(keys({ sources: ['conn:any'] }), rules({}, { sourceIds: ['conn:other'] }))).toBe(false)
  })
  it('one source can feed several boards; items on none are Unsorted', () => {
    const boards = [
      { id: 'work', rules: rules({ sourceIds: ['conn:gmail-1'] }) },
      { id: 'pta', rules: rules({ personIds: ['person-teacher'] }) },
      { id: 'home', rules: rules({ projectIds: ['project-house'] }) },
    ]
    const both = keys({ sources: ['conn:gmail-1'], people: ['person-teacher'] })
    expect(boardsForItem(both, boards)).toEqual(['work', 'pta'])
    expect(boardsForItem(keys({ projects: ['project-house'] }), boards)).toEqual(['home'])
    const loose = boardsForItem(keys({ sources: ['conn:gmail-2'] }), boards)
    expect(loose).toEqual([])
    expect(onLens(loose, 'unsorted')).toBe(true)
    expect(onLens(['work', 'pta'], 'unsorted')).toBe(false)
    expect(onLens(['work', 'pta'], 'pta')).toBe(true)
    expect(onLens([], 'all')).toBe(true)
  })
  it('stored rules are made whole, and junk becomes no rules', () => {
    expect(normalizeRules({ include: { tagIds: ['t'] } })).toEqual(rules({ tagIds: ['t'] }))
    expect(normalizeRules(null)).toEqual(EMPTY_RULES)
    expect(normalizeRules({ include: { tagIds: 'nope' } })).toEqual(EMPTY_RULES)
  })
})
