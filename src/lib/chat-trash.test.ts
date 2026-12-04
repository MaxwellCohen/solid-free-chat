import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CHAT_TRASH_KEY,
  MAX_TRASH_ENTRIES,
  TRASH_TTL_MS,
  loadChatTrash,
  parseChatTrash,
  purgeTrash,
  pushTrashEntry,
  saveChatTrash,
  takeTrashEntry,
} from './chat-trash'
import type { TrashEntry } from './chat-trash'

function entry(
  id: string,
  deletedAt: number,
  orderIndex = 0,
): TrashEntry {
  return {
    deletedAt,
    orderIndex,
    conversation: {
      id,
      title: `Chat ${id}`,
      updatedAt: deletedAt,
      skillIds: [],
    },
    messages: [],
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  try {
    localStorage.removeItem(CHAT_TRASH_KEY)
  } catch {
    /* ignore */
  }
})

describe('purgeTrash', () => {
  it('drops expired entries and caps to the newest', () => {
    const now = 1_000_000
    const fresh = entry('a', now - 1000)
    const old = entry('b', now - TRASH_TTL_MS - 1)
    expect(purgeTrash([fresh, old], now).map((e) => e.conversation.id)).toEqual([
      'a',
    ])

    const many = Array.from({ length: MAX_TRASH_ENTRIES + 5 }, (_, i) =>
      entry(`c${i}`, now - i),
    )
    const capped = purgeTrash(many, now)
    expect(capped).toHaveLength(MAX_TRASH_ENTRIES)
    expect(capped[0].conversation.id).toBe('c0')
  })
})

describe('pushTrashEntry / takeTrashEntry', () => {
  it('replaces by id and removes on take', () => {
    const now = 5_000
    let list = pushTrashEntry([], entry('x', now, 2), now)
    list = pushTrashEntry(list, entry('x', now + 10, 1), now + 10)
    expect(list).toHaveLength(1)
    expect(list[0].orderIndex).toBe(1)
    const taken = takeTrashEntry(list, 'x')
    expect(taken.entry?.conversation.id).toBe('x')
    expect(taken.next).toEqual([])
    expect(takeTrashEntry(taken.next, 'x').entry).toBeNull()
  })
})

describe('parse / load / save', () => {
  it('ignores malformed rows and persists round-trips', () => {
    expect(parseChatTrash(null)).toEqual([])
    expect(parseChatTrash('{')).toEqual([])
    expect(parseChatTrash(JSON.stringify([{ deletedAt: 1 }]))).toEqual([])

    const now = Date.now()
    const e = entry('z', now, 3)
    expect(
      parseChatTrash(JSON.stringify([e]), now).map((x) => x.conversation.id),
    ).toEqual(['z'])

    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v)
      },
      removeItem: (k: string) => {
        store.delete(k)
      },
    })
    saveChatTrash([e])
    expect(loadChatTrash(now).map((x) => x.conversation.id)).toEqual(['z'])
  })
})
