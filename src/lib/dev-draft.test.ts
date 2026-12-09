import { describe, expect, it } from 'vitest'

import {
  DRAFT_KEY,
  clearDraft,
  loadDraft,
  sameFiles,
  saveDraft,
} from './dev-draft'
import type { DraftStorage } from './dev-draft'

function memory(initial: Record<string, string> = {}): DraftStorage & {
  data: Record<string, string>
} {
  const data = { ...initial }
  return {
    data,
    getItem: (k) => data[k] ?? null,
    setItem: (k, v) => {
      data[k] = v
    },
    removeItem: (k) => {
      delete data[k]
    },
  }
}

describe('dev draft', () => {
  it('round-trips files, tabs and the typed prompt', () => {
    const s = memory()
    const draft = {
      files: { 'index.html': '<p>', 'main.js': 'x' },
      selected: 'main.js',
      openTabs: ['index.html', 'main.js'],
      prompt: 'half an idea',
    }
    expect(saveDraft(draft, s)).toBe(true)
    expect(loadDraft(s)).toEqual(draft)
  })

  it('returns undefined when nothing or junk is stored', () => {
    expect(loadDraft(memory())).toBeUndefined()
    expect(loadDraft(memory({ [DRAFT_KEY]: '{oops' }))).toBeUndefined()
    expect(loadDraft(memory({ [DRAFT_KEY]: '"text"' }))).toBeUndefined()
    expect(loadDraft(memory({ [DRAFT_KEY]: '{"files":3}' }))).toBeUndefined()
    expect(loadDraft(undefined)).toBeUndefined()
  })

  it('drops tabs and selection that point at missing files', () => {
    const s = memory({
      [DRAFT_KEY]: JSON.stringify({
        files: { 'a.js': '1', 'bad.js': 7 },
        selected: 'gone.js',
        openTabs: ['gone.js', 'a.js', 4],
        prompt: 9,
      }),
    })
    expect(loadDraft(s)).toEqual({
      files: { 'a.js': '1' },
      selected: 'a.js',
      openTabs: ['a.js'],
      prompt: '',
    })
  })

  it('reports a refused write instead of throwing', () => {
    const full: DraftStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
      removeItem: () => {},
    }
    const draft = { files: {}, selected: '', openTabs: [], prompt: '' }
    expect(saveDraft(draft, full)).toBe(false)
    expect(saveDraft(draft, undefined)).toBe(false)
  })

  it('clears the stored draft', () => {
    const s = memory({ [DRAFT_KEY]: '{}' })
    clearDraft(s)
    expect(s.data).toEqual({})
  })

  it('compares file maps by content', () => {
    expect(sameFiles({ a: '1' }, { a: '1' })).toBe(true)
    expect(sameFiles({ a: '1' }, { a: '2' })).toBe(false)
    expect(sameFiles({ a: '1' }, { a: '1', b: '' })).toBe(false)
    expect(sameFiles({ a: '1', b: '' }, { a: '1' })).toBe(false)
  })
})
