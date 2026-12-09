import { describe, expect, it } from 'vitest'
import { computeInsights, dayKey, formatDayKey, shortLabel } from './insights'

const NOW = new Date(2026, 5, 10, 12).getTime()
const DAY = 86_400_000

function msg(offsetDays: number, tokens = 0) {
  const t = NOW - offsetDays * DAY
  return {
    id: String(Math.random()),
    role: 'user',
    parts: [],
    createdAt: new Date(t),
    ...(tokens
      ? {
          tokenUsage: {
            promptTokens: 0,
            completionTokens: 0,
            totalTokens: tokens,
            recordedAt: t,
          },
        }
      : {}),
  } as never
}

function state(chats: Record<string, { title: string; msgs: unknown[] }>) {
  const ids = Object.keys(chats)
  return {
    conversationOrder: ids,
    conversationsById: Object.fromEntries(
      ids.map((id) => [
        id,
        { id, title: chats[id].title, updatedAt: NOW, skillIds: [] },
      ]),
    ),
    messagesByConversationId: Object.fromEntries(
      ids.map((id) => [id, chats[id].msgs]),
    ),
  } as never
}

describe('computeInsights', () => {
  it('handles empty state', () => {
    const r = computeInsights(state({}), NOW)
    expect(r.chats).toBe(0)
    expect(r.perDay).toHaveLength(30)
    expect(r.currentStreak).toBe(0)
    expect(r.topByTokens).toEqual([])
  })

  it('totals, per-day, streaks and rankings', () => {
    const r = computeInsights(
      state({
        a: { title: 'A', msgs: [msg(0, 100), msg(1, 50), msg(2)] },
        b: { title: '', msgs: [msg(10, 500)] },
      }),
      NOW,
    )
    expect(r.chats).toBe(2)
    expect(r.messages).toBe(4)
    expect(r.tokens).toBe(650)
    expect(r.perDay.at(-1)).toEqual({ day: dayKey(NOW), count: 1 })
    expect(r.activeDays).toBe(4)
    expect(r.currentStreak).toBe(3)
    expect(r.longestStreak).toBe(3)
    expect(r.topByTokens[0].title).toBe('Untitled chat')
    expect(r.longest[0].id).toBe('a')
  })

  it('streak survives an idle today', () => {
    const r = computeInsights(
      state({ a: { title: 'A', msgs: [msg(1), msg(2)] } }),
      NOW,
    )
    expect(r.currentStreak).toBe(2)
  })
})

describe('insights extras', () => {
  it('matches hand-counted numbers for a small history', () => {
    const r = computeInsights(
      state({
        a: { title: 'Alpha', msgs: [msg(0, 10), msg(0, 5), msg(1), msg(3)] },
        b: { title: '', msgs: [msg(3, 7), msg(3), msg(40, 100)] },
        c: { title: 'Empty', msgs: [] },
      }),
      NOW,
    )
    expect(r.chats).toBe(3)
    expect(r.messages).toBe(7)
    expect(r.tokens).toBe(122)
    expect(r.cost).toBe(0)
    // Days with messages: today, yesterday, 3 days ago, 40 days ago.
    expect(r.activeDays).toBe(4)
    expect(r.currentStreak).toBe(2)
    expect(r.longestStreak).toBe(2)
    expect(r.busiestDay).toEqual({ day: dayKey(NOW - 3 * DAY), count: 3 })
    expect(r.perDay).toHaveLength(30)
    // The message from 40 days ago is outside the 30-day chart.
    expect(r.perDay.reduce((n, d) => n + d.count, 0)).toBe(6)
    expect(r.perDay.at(-1)).toEqual({ day: dayKey(NOW), count: 2 })
    expect(r.topByTokens.map((x) => [x.title, x.tokens])).toEqual([
      ['Untitled chat', 107],
      ['Alpha', 15],
    ])
    expect(r.longest.map((x) => [x.id, x.messages])).toEqual([
      ['a', 4],
      ['b', 3],
      ['c', 0],
    ])
  })

  it('has no busiest day without messages', () => {
    expect(computeInsights(state({}), NOW).busiestDay).toBeNull()
  })

  it('shortens long labels with an ellipsis', () => {
    expect(shortLabel('short')).toBe('short')
    expect(shortLabel('a'.repeat(28))).toBe('a'.repeat(28))
    const cut = shortLabel('x'.repeat(40))
    expect(cut).toHaveLength(28)
    expect(cut.endsWith('…')).toBe(true)
    expect(shortLabel('one   two\nthree', 20)).toBe('one two three')
  })

  it('formats a day key without the year', () => {
    expect(formatDayKey('2026-06-09', 'en-US')).toBe('Jun 9')
  })
})
