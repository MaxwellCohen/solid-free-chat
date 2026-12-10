import { describe, expect, it } from 'vitest'

import {
  buildAgentMessages,
  checkFileName,
  describeAgentError,
  summarizeActivity,
  toolStartLabel,
  workspaceContext,
} from './dev-agent'

describe('describeAgentError', () => {
  it('explains a busy model', () => {
    expect(
      describeAgentError(
        new Error(
          'This model is currently experiencing high demand. Please try again later.',
        ),
      ),
    ).toMatch(/busy right now/)
    expect(
      describeAgentError(new Error('Provider returned error 503')),
    ).toMatch(/busy right now/)
  })
  it('never shows a dump of JSON', () => {
    expect(
      describeAgentError(
        new Error('[ { "expected": "number", "code": "invalid_type" } ]'),
      ),
    ).toBe(
      'The model sent a reply the app could not read. Send again, or pick another model.',
    )
  })
  it('explains a rejected key', () => {
    expect(
      describeAgentError(Object.assign(new Error('nope'), { status: 401 })),
    ).toMatch(/rejected your API key.*Chat page/)
    expect(describeAgentError(new Error('401 No auth credentials'))).toMatch(
      /rejected your API key/,
    )
  })

  it('explains rate limits, with the wait when known', () => {
    expect(describeAgentError(new Error('Rate limit exceeded'))).toMatch(
      /Too many requests right now/,
    )
    expect(
      describeAgentError(
        Object.assign(new Error('429'), {
          status: 429,
          headers: { 'retry-after': '30' },
        }),
      ),
    ).toMatch(/Try again in 30s/)
  })

  it('explains a model without tool calling', () => {
    expect(
      describeAgentError(
        new Error('No endpoints found that support tool use.'),
      ),
    ).toMatch(/can't use tools/)
  })

  it('explains network failures and names another provider', () => {
    expect(describeAgentError(new TypeError('Failed to fetch'), 'Groq')).toBe(
      'Could not reach Groq. Check your connection, then send again.',
    )
  })

  it('keeps the original text for unknown errors', () => {
    expect(describeAgentError(new Error('weird thing'))).toBe(
      'The agent stopped with an error: weird thing',
    )
    expect(describeAgentError(undefined)).toMatch(/Send again to retry/)
  })
})

describe('checkFileName', () => {
  const files = { 'index.html': '', 'main.js': '' }

  it('accepts and normalizes a new path', () => {
    expect(checkFileName(' ./src//util.js ', files)).toEqual({
      ok: true,
      path: 'src/util.js',
    })
  })

  it('rejects empty, escaping and odd names', () => {
    expect(checkFileName('  ', files)).toEqual({
      ok: false,
      error: 'Enter a file name.',
    })
    expect(checkFileName('../../etc/passwd', files).ok).toBe(false)
    expect(checkFileName('my file.js', files).ok).toBe(false)
    expect(checkFileName('a?.js', files).ok).toBe(false)
  })

  it('rejects duplicates, except the file being renamed', () => {
    expect(checkFileName('main.js', files)).toEqual({
      ok: false,
      error: 'main.js already exists.',
    })
    expect(checkFileName('main.js', files, 'main.js')).toEqual({
      ok: true,
      path: 'main.js',
    })
    expect(checkFileName('index.html', files, 'main.js').ok).toBe(false)
  })

  it('is not fooled by object prototype names', () => {
    expect(checkFileName('constructor', files)).toEqual({
      ok: true,
      path: 'constructor',
    })
  })
})

describe('buildAgentMessages', () => {
  it('appends the new request after earlier turns', () => {
    expect(
      buildAgentMessages(
        [
          { role: 'user', content: 'build a counter' },
          { role: 'assistant', content: 'Done.' },
        ],
        'make it blue',
      ),
    ).toEqual([
      { role: 'user', content: 'build a counter' },
      { role: 'assistant', content: 'Done.' },
      { role: 'user', content: 'make it blue' },
    ])
  })

  it('keeps only recent turns, starting with a user turn, and trims long ones', () => {
    const turns = Array.from({ length: 11 }, (_, i) => ({
      role: i % 2 === 0 ? ('user' as const) : ('assistant' as const),
      content: i === 10 ? 'x'.repeat(5000) : `t${i}`,
    }))
    const out = buildAgentMessages(turns, 'next')
    expect(out[0]).toEqual({ role: 'user', content: 't4' })
    expect(out.at(-1)).toEqual({ role: 'user', content: 'next' })
    expect(out.at(-2)?.content.length).toBe(2001)
    expect(out.length).toBe(8)
  })
})

describe('activity text', () => {
  it('lists current files for the model', () => {
    expect(workspaceContext({ 'main.js': '', 'index.html': '' })).toContain(
      'index.html, main.js',
    )
    expect(workspaceContext({})).toMatch(/no files/)
  })

  it('labels tool starts', () => {
    expect(toolStartLabel('write_file')).toBe('Writing a file…')
    expect(toolStartLabel('build')).toBe('Building…')
    expect(toolStartLabel('other')).toBe('Working…')
  })

  it('summarizes a run without repeating files', () => {
    expect(
      summarizeActivity(['wrote a.js', 'built', 'wrote a.js', 'deleted b.js']),
    ).toBe('wrote a.js; deleted b.js')
    expect(summarizeActivity(['built'])).toBe('no files changed')
    expect(
      summarizeActivity(['1', '2', '3', '4', '5'].map((n) => `wrote ${n}.js`)),
    ).toBe('wrote 1.js, 2.js, 3.js and 2 more')
  })
})
