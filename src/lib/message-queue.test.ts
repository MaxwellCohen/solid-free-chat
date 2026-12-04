import { describe, expect, it } from 'vitest'
import { queuePreview, shouldFlushQueue } from './message-queue'

describe('queuePreview', () => {
  it('clips a long message onto one line', () => {
    const text = 'word '.repeat(50)
    const preview = queuePreview({ text, imageCount: 0, fileCount: 0 })
    expect(preview.endsWith('…')).toBe(true)
    expect(preview.length).toBeLessThanOrEqual(160)
    expect(preview).not.toMatch(/\n/)
  })

  it('mentions attachments, with or without text', () => {
    expect(
      queuePreview({ text: 'see this', imageCount: 2, fileCount: 1 }),
    ).toBe('see this · 2 images, 1 PDF')
    expect(queuePreview({ text: '  ', imageCount: 1, fileCount: 0 })).toBe(
      '1 image',
    )
  })
})

describe('shouldFlushQueue', () => {
  const ready = {
    finished: true,
    hasError: false,
    willNudge: false,
    hasQueue: true,
  }

  it('sends after a clean finish', () => {
    expect(shouldFlushQueue(ready)).toBe(true)
  })

  it('holds the message when the run failed, will nudge, or nothing is queued', () => {
    expect(shouldFlushQueue({ ...ready, hasError: true })).toBe(false)
    expect(shouldFlushQueue({ ...ready, willNudge: true })).toBe(false)
    expect(shouldFlushQueue({ ...ready, hasQueue: false })).toBe(false)
    expect(shouldFlushQueue({ ...ready, finished: false })).toBe(false)
  })
})
