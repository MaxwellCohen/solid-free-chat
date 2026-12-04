import { describe, expect, it } from 'vitest'
import { formatRelativeTime } from './relative-time'

const NOW = Date.UTC(2026, 5, 15, 12, 0, 0)

describe('formatRelativeTime', () => {
  it('covers the near past', () => {
    expect(formatRelativeTime(NOW - 10_000, NOW)).toBe('just now')
    expect(formatRelativeTime(NOW - 60_000, NOW)).toBe('1 min ago')
    expect(formatRelativeTime(NOW - 5 * 60_000, NOW)).toBe('5 min ago')
    expect(formatRelativeTime(NOW - 60 * 60_000, NOW)).toBe('1 hr ago')
    expect(formatRelativeTime(NOW - 5 * 60 * 60_000, NOW)).toBe('5 hr ago')
  })

  it('covers days and older dates', () => {
    expect(formatRelativeTime(NOW - 24 * 60 * 60_000, NOW)).toBe('yesterday')
    expect(formatRelativeTime(NOW - 3 * 24 * 60 * 60_000, NOW)).toBe(
      '3 days ago',
    )
    const older = Date.UTC(2026, 4, 1, 12, 0, 0)
    expect(formatRelativeTime(older, NOW)).toMatch(/May/)
  })

  it('tolerates junk', () => {
    expect(formatRelativeTime(Number.NaN, NOW)).toBe('just now')
    expect(formatRelativeTime(NOW + 60_000, NOW)).toBe('just now')
  })
})
