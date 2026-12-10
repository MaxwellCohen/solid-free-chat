import { describe, expect, it } from 'vitest'

import {
  acceptAllSuggestions,
  applySuggestion,
  loadReviewDraft,
  parseReviewComments,
  readReviewComments,
  saveReviewDraft,
  segmentText,
} from './writing-review'

function memoryStorage() {
  const store = new Map<string, string>()
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  }
}

describe('writing-review', () => {
  it('parses a JSON array wrapped in prose and drops malformed items', () => {
    const raw =
      'Here: [{"kind":"grammar","quote":"teh","comment":"typo","suggestion":"the"},{"quote":1},{"kind":"bogus","quote":"x","comment":"c"}] done'
    const out = parseReviewComments(raw)
    expect(out).toHaveLength(2)
    expect(out[0]).toMatchObject({ kind: 'grammar', suggestion: 'the' })
    expect(out[1].kind).toBe('style')
  })

  it('returns [] for unparseable output', () => {
    expect(parseReviewComments('no json')).toEqual([])
    expect(parseReviewComments('[oops]')).toEqual([])
  })

  it('tells an unreadable reply apart from a real empty list', () => {
    expect(readReviewComments('[]')).toEqual([])
    expect(readReviewComments('Looks good!')).toBeNull()
    expect(readReviewComments('[{"quote":"a","comm')).toBeNull()
    expect(readReviewComments('[{"text":"a","note":"b"}]')).toBeNull()
    expect(
      readReviewComments('```json\n[{"quote":"a","comment":"b"}]\n```'),
    ).toHaveLength(1)
  })

  it('segments text and reports unmatched/overlapping quotes', () => {
    const comments = parseReviewComments(
      '[{"quote":"hello world","comment":"a"},{"quote":"world","comment":"b"},{"quote":"nope","comment":"c"}]',
    )
    const { segments, unmatched } = segmentText('say hello world now', comments)
    expect(segments.map((s) => s.type)).toEqual(['text', 'mark', 'text'])
    expect(unmatched).toHaveLength(2)
  })

  it('applies a suggestion', () => {
    const [c] = parseReviewComments(
      '[{"quote":"teh","comment":"typo","suggestion":"the"}]',
    )
    expect(applySuggestion('fix teh typo', c)).toBe('fix the typo')
  })

  it('applySuggestion is a no-op when the quote is gone', () => {
    const [c] = parseReviewComments(
      '[{"quote":"teh","comment":"typo","suggestion":"the"}]',
    )
    expect(applySuggestion('already fixed', c)).toBe('already fixed')
  })

  it('acceptAllSuggestions applies in order and skips missing quotes', () => {
    const comments = parseReviewComments(
      JSON.stringify([
        {
          kind: 'grammar',
          quote: 'teh',
          comment: 'typo',
          suggestion: 'the',
        },
        {
          kind: 'style',
          quote: 'teh',
          comment: 'second same quote',
          suggestion: 'THE',
        },
        {
          kind: 'clarity',
          quote: 'fox',
          comment: 'animal',
          suggestion: 'dog',
        },
        { kind: 'tone', quote: 'gone', comment: 'missing', suggestion: 'x' },
        { kind: 'style', quote: 'lazy', comment: 'keep' },
      ]),
    )
    const { text, remaining, applied } = acceptAllSuggestions(
      'teh quick fox is lazy',
      comments,
    )
    // First "teh" -> "the"; second "teh" no longer present; fox -> dog; gone skipped; lazy kept
    expect(text).toBe('the quick dog is lazy')
    expect(applied).toBe(2)
    expect(remaining).toHaveLength(1)
    expect(remaining[0].quote).toBe('lazy')
  })

  it('persists draft text and focus', () => {
    const storage = memoryStorage()
    saveReviewDraft({ text: 'draft post', focus: 'critique' }, storage)
    expect(loadReviewDraft(storage)).toEqual({
      text: 'draft post',
      focus: 'critique',
    })
    saveReviewDraft({ text: '   ', focus: 'editor' }, storage)
    expect(loadReviewDraft(storage)).toEqual({ text: '', focus: 'editor' })
  })
})
