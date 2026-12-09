import { describe, expect, it } from 'vitest'
import {
  collectBookmarks,
  filterBookmarks,
  isLongSavedText,
  snippet,
} from './bookmarks'
import type { SavedMessage } from './bookmarks'
import { toggleBookmarkInMessages } from '../store/chat.store'
import type { ChatUIMessage } from '../store/chat.store'

const msg = (id: string, bookmarked?: boolean): ChatUIMessage =>
  ({
    id,
    role: 'assistant',
    parts: [{ type: 'text', content: `text ${id}` }],
    ...(bookmarked ? { bookmarked } : {}),
  }) as ChatUIMessage

describe('bookmarks', () => {
  it('collects bookmarked messages across chats in order', () => {
    const conv = (id: string) => ({
      id,
      title: `T${id}`,
      updatedAt: 0,
      skillIds: [],
    })
    const out = collectBookmarks({
      conversationOrder: ['a', 'b', 'gone'],
      conversationsById: { a: conv('a'), b: conv('b') },
      messagesByConversationId: {
        a: [msg('1'), msg('2', true)],
        b: [msg('3', true)],
        gone: [msg('4', true)],
      },
    })
    expect(out.map((m) => [m.conversationId, m.messageId, m.text])).toEqual([
      ['a', '2', 'text 2'],
      ['b', '3', 'text 3'],
    ])
    expect(out[0].conversationTitle).toBe('Ta')
  })

  it('toggles the flag on and off', () => {
    const on = toggleBookmarkInMessages([msg('1')], '1')
    expect(on[0].bookmarked).toBe(true)
    const off = toggleBookmarkInMessages(on, '1')
    expect('bookmarked' in off[0]).toBe(false)
  })

  it('snippet flattens and truncates', () => {
    expect(snippet('a\n\n b')).toBe('a b')
    expect(snippet('x'.repeat(200), 10)).toHaveLength(10)
  })
})

describe('filterBookmarks', () => {
  const item = (conversationTitle: string, text: string) =>
    ({ conversationTitle, text }) as SavedMessage
  const items = [
    item('Trip to Lisbon', 'Take tram 28 early.'),
    item('Recipes', 'Lisbon custard tarts need a hot oven.'),
    item('Recipes', 'Bread: 500g flour.'),
  ]

  it('returns everything for an empty query', () => {
    expect(filterBookmarks(items, '   ')).toBe(items)
  })

  it('matches text or chat title, ignoring case', () => {
    expect(filterBookmarks(items, 'LISBON')).toHaveLength(2)
    expect(filterBookmarks(items, 'recipes')).toHaveLength(2)
  })

  it('needs every word to match', () => {
    expect(filterBookmarks(items, 'recipes lisbon')).toEqual([items[1]])
    expect(filterBookmarks(items, 'nothing here')).toEqual([])
  })
})

describe('isLongSavedText', () => {
  it('folds long or many-line messages only', () => {
    expect(isLongSavedText('short')).toBe(false)
    expect(isLongSavedText('x'.repeat(701))).toBe(true)
    expect(isLongSavedText(Array(15).fill('line').join('\n'))).toBe(true)
  })
})
