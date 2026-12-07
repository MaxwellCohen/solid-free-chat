import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  isDictationSupported,
  isSpeechSynthesisSupported,
  joinDictation,
  markdownToSpeechText,
  splitSpeechChunks,
} from './speech'

afterEach(() => vi.unstubAllGlobals())

describe('markdownToSpeechText', () => {
  it('replaces code blocks and strips markdown', () => {
    const out = markdownToSpeechText(
      '# Title\n\nSee [docs](http://x.y) and **bold** `code`.\n\n```js\nconst a = 1\n```\n\n- item',
    )
    expect(out).toBe('Title See docs and bold code. code block omitted. item')
  })
  it('handles unterminated fences', () => {
    expect(markdownToSpeechText('hi\n```\nx')).toBe('hi code block omitted.')
  })
})

describe('joinDictation', () => {
  it('joins with spacing', () => {
    expect(joinDictation('a', 'b')).toBe('a b')
    expect(joinDictation('a ', 'b')).toBe('a b')
    expect(joinDictation('', ' b')).toBe('b')
    expect(joinDictation('a', '  ')).toBe('a')
  })
})

describe('splitSpeechChunks', () => {
  it('keeps short text as one chunk', () => {
    expect(splitSpeechChunks('Hello there.')).toEqual(['Hello there.'])
    expect(splitSpeechChunks('   ')).toEqual([])
  })

  it('splits on sentences before the soft cap', () => {
    const a = 'A'.repeat(100) + '.'
    const b = 'B'.repeat(100) + '.'
    const chunks = splitSpeechChunks(`${a} ${b}`, 150)
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.join(' ').replace(/\s+/g, ' ')).toContain('A')
    expect(chunks.every((c) => c.length <= 150)).toBe(true)
  })

  it('never drops words around mid-word periods', () => {
    const text =
      'Version 2.0 is out and pi is 3.14 today. See file.ts for more! Done'
    const chunks = splitSpeechChunks(text, 30)
    expect(chunks.join(' ')).toBe(text)
    expect(chunks.every((c) => c.length <= 30)).toBe(true)
    expect(chunks[0]).toBe('Version 2.0 is out and pi is')
  })

  it('hard-splits a long sentence without spaces past the cap', () => {
    const long = 'x'.repeat(500)
    const chunks = splitSpeechChunks(long, 100)
    expect(chunks.length).toBe(5)
    expect(chunks.every((c) => c.length <= 100)).toBe(true)
  })
})

describe('support detection', () => {
  it('detects SpeechRecognition', () => {
    expect(isDictationSupported()).toBe(false)
    vi.stubGlobal('webkitSpeechRecognition', class {})
    expect(isDictationSupported()).toBe(true)
  })
  it('detects speechSynthesis', () => {
    expect(isSpeechSynthesisSupported()).toBe(false)
    vi.stubGlobal('speechSynthesis', {})
    vi.stubGlobal('SpeechSynthesisUtterance', class {})
    expect(isSpeechSynthesisSupported()).toBe(true)
  })
})
