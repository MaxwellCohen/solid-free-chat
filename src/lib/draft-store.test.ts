import { describe, expect, it } from 'vitest'

import { createDraftStore } from './draft-store'

function memory(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  }
}

const defaults = {
  text: '',
  count: 1,
  tags: [] as string[],
  pick: null as string | null,
}

describe('createDraftStore', () => {
  it('round-trips a draft', () => {
    const m = memory()
    const store = createDraftStore('k', defaults, { storage: () => m })
    store.save({ text: 'hello', count: 3, tags: ['a'], pick: 'x' })
    expect(store.load()).toEqual({
      text: 'hello',
      count: 3,
      tags: ['a'],
      pick: 'x',
    })
    store.clear()
    expect(store.load()).toEqual(defaults)
  })

  it('returns fresh defaults that callers can mutate safely', () => {
    const store = createDraftStore('k', defaults, { storage: () => memory() })
    store.load().tags.push('leak')
    expect(store.load().tags).toEqual([])
  })

  it('ignores corrupt JSON and wrong-typed fields', () => {
    const bad = createDraftStore('k', defaults, {
      storage: () => memory({ k: '{not json' }),
    })
    expect(bad.load()).toEqual(defaults)
    const mixed = createDraftStore('k', defaults, {
      storage: () =>
        memory({
          k: JSON.stringify({
            text: 5,
            count: '2',
            tags: 'x',
            pick: 4,
            extra: 1,
          }),
        }),
    })
    expect(mixed.load()).toEqual(defaults)
    const arr = createDraftStore('k', defaults, {
      storage: () => memory({ k: '[1,2]' }),
    })
    expect(arr.load()).toEqual(defaults)
  })

  it('cuts very long text and applies the custom check', () => {
    const m = memory({ k: JSON.stringify({ text: 'abcdef', count: 99 }) })
    const store = createDraftStore('k', defaults, {
      storage: () => m,
      maxText: 3,
      check: (d) => ({ ...d, count: Math.min(d.count, 5) }),
    })
    expect(store.load()).toMatchObject({ text: 'abc', count: 5 })
  })

  it('does not throw when storage is unavailable', () => {
    const store = createDraftStore('k', defaults, {
      storage: () => {
        throw new Error('blocked')
      },
    })
    expect(store.load()).toEqual(defaults)
    expect(() => store.save(defaults)).not.toThrow()
    expect(() => store.clear()).not.toThrow()
  })
})
