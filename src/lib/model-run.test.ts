import { describe, expect, it } from 'vitest'

import {
  MissingApiKeyError,
  briefErrorText,
  modelErrorInfo,
  modelErrorMessage,
  runModelText,
  BUSY_RETRY_WAITS_MS,
  ROUTER_FALLBACK_NOTE,
  routerFallbackFor,
  streamModel,
} from './model-run'
import type { ModelRunDeps } from './model-run'
import type { RunAgentOptions } from './harness/run-agent'

const target = { providerId: 'openrouter', modelId: 'a/b:free' }

function deps(
  chunks: unknown[],
  seen: { options?: RunAgentOptions } = {},
  key = 'sk-test',
): ModelRunDeps {
  return {
    loadKey: () => key,
    runAgent: async function* (options) {
      seen.options = options
      for (const c of chunks) yield c as never
    },
  }
}

describe('streamModel', () => {
  it('yields text and usage, and sends a single user message for `prompt`', async () => {
    const seen: { options?: RunAgentOptions } = {}
    const events = []
    for await (const ev of streamModel(
      { target, prompt: 'hi', systemPrompt: 'be brief' },
      deps(
        [
          { type: 'TEXT_MESSAGE_CONTENT', delta: 'Hel' },
          { type: 'TEXT_MESSAGE_CONTENT', delta: 'lo' },
          { type: 'RUN_FINISHED', usage: { totalTokens: 7 } },
        ],
        seen,
      ),
    )) {
      events.push(ev)
    }
    expect(events).toEqual([
      { type: 'text', delta: 'Hel' },
      { type: 'text', delta: 'lo' },
      {
        type: 'usage',
        promptTokens: undefined,
        completionTokens: undefined,
        totalTokens: 7,
      },
    ])
    expect(seen.options).toMatchObject({
      apiKey: 'sk-test',
      providerId: 'openrouter',
      model: 'a/b:free',
      systemPrompt: 'be brief',
      messages: [{ role: 'user', content: 'hi' }],
    })
  })

  it('throws MissingApiKeyError before calling the model', async () => {
    const seen: { options?: RunAgentOptions } = {}
    await expect(
      runModelText({ target, prompt: 'hi' }, deps([], seen, '')),
    ).rejects.toBeInstanceOf(MissingApiKeyError)
    expect(seen.options).toBeUndefined()
  })

  it('turns a RUN_ERROR chunk into a classifiable error', async () => {
    const run = runModelText(
      { target, prompt: 'hi' },
      deps([
        {
          type: 'RUN_ERROR',
          message: 'Rate limited (429). Retry after 30s.',
          error: { code: 429 },
        },
      ]),
    )
    const err = await run.catch((e: unknown) => e)
    expect(modelErrorInfo(err, 'openrouter').kind).toBe('rate-limit')
    expect(modelErrorMessage(err, 'openrouter')).toMatch(/^Rate limited\. /)
  })

  it('passes wait notes through and clears them at the end', async () => {
    const notes: string[] = []
    const d: ModelRunDeps = {
      loadKey: () => 'k',
      runAgent: async function* (options) {
        options.onWait?.({ reason: 'rate-limit', waitMs: 4000, attempt: 1 })
        options.onResume?.()
        yield { type: 'TEXT_MESSAGE_CONTENT', delta: 'ok' } as never
      },
    }
    const soFar: string[] = []
    const text = await runModelText(
      {
        target,
        prompt: 'hi',
        onNote: (n) => notes.push(n),
        onText: (t) => soFar.push(t),
      },
      d,
    )
    expect(text).toBe('ok')
    expect(soFar).toEqual(['ok'])
    expect(notes).toEqual(['Rate limited, retrying in 4s…', '', ''])
  })

  it('does not report notes after the caller aborted', async () => {
    const notes: string[] = []
    const ac = new AbortController()
    const d: ModelRunDeps = {
      loadKey: () => 'k',
      // eslint-disable-next-line require-yield
      runAgent: async function* (options) {
        ac.abort()
        options.onWait?.({ reason: 'queued', waitMs: 0, attempt: 1 })
      },
    }
    await runModelText(
      { target, prompt: 'hi', signal: ac.signal, onNote: (n) => notes.push(n) },
      d,
    )
    expect(notes).toEqual([''])
  })
})

describe('error text', () => {
  it('explains a missing key', () => {
    const e = new MissingApiKeyError('openrouter')
    expect(modelErrorInfo(e).needsReconnect).toBe(true)
    expect(modelErrorMessage(e)).toMatch(/Add your OpenRouter API key/)
  })

  it('never shows raw provider JSON', () => {
    const e = new Error('{"error":{"message":"boom","stack":"x"}}')
    expect(modelErrorMessage(e)).not.toContain('{')
    expect(briefErrorText(modelErrorInfo(e))).not.toContain('{')
  })

  it('maps the opaque validation error to key advice', () => {
    const info = modelErrorInfo(new Error('Response validation failed'))
    expect(info.title).toMatch(/rejected the request/)
    expect(info.detail).toMatch(/API key/)
  })

  it('names a busy model', () => {
    expect(modelErrorMessage(new Error('Model busy (503).'))).toMatch(
      /^Model is busy\. /,
    )
  })
})

describe('streamModel when the model says it is busy mid-response', () => {
  const busy = { type: 'RUN_ERROR', message: 'The model is overloaded' }
  const text = { type: 'TEXT_MESSAGE_CONTENT', delta: 'ok' }

  function scripted(runs: unknown[][]) {
    let calls = 0
    const waits: number[] = []
    const d: ModelRunDeps = {
      loadKey: () => 'k',
      sleep: async (ms) => {
        waits.push(ms)
      },
      runAgent: async function* () {
        const run = runs[Math.min(calls++, runs.length - 1)]
        for (const c of run) yield c as never
      },
    }
    return { d, waits, calls: () => calls }
  }

  it('asks again, says why, and returns the answer', async () => {
    const { d, waits, calls } = scripted([[busy], [busy], [text]])
    const notes: string[] = []
    const out = await runModelText(
      { target, prompt: 'hi', onNote: (n) => notes.push(n) },
      d,
    )
    expect(out).toBe('ok')
    expect(calls()).toBe(3)
    expect(waits).toEqual(BUSY_RETRY_WAITS_MS)
    expect(notes).toContain('Model busy, retrying in 3s…')
    expect(notes.at(-1)).toBe('')
  })

  it('gives up after the last wait', async () => {
    const { d, calls } = scripted([[busy]])
    await expect(runModelText({ target, prompt: 'hi' }, d)).rejects.toThrow(
      'overloaded',
    )
    expect(calls()).toBe(BUSY_RETRY_WAITS_MS.length + 1)
  })

  it('does not ask again once text has been shown, unless the caller can restart', async () => {
    const { d, calls } = scripted([[text, busy]])
    const run = async () => {
      for await (const _ of streamModel({ target, prompt: 'hi' }, d)) void _
    }
    await expect(run()).rejects.toThrow()
    expect(calls()).toBe(1)
  })

  it('restarts a reply that broke off part-way, dropping the partial text', async () => {
    const half = { type: 'TEXT_MESSAGE_CONTENT', delta: 'half an ans' }
    const { d, calls } = scripted([[half, busy], [text]])
    const events: string[] = []
    for await (const ev of streamModel(
      { target, prompt: 'hi', restartable: true },
      d,
    ))
      events.push(ev.type === 'text' ? ev.delta : ev.type)
    expect(events).toEqual(['half an ans', 'restart', 'ok'])
    expect(calls()).toBe(2)

    const again = scripted([[half, busy], [text]])
    const seen: string[] = []
    const out = await runModelText(
      { target, prompt: 'hi', onText: (t) => seen.push(t) },
      again.d,
    )
    expect(out).toBe('ok')
    expect(seen).toEqual(['half an ans', '', 'ok'])
  })

  it('never restarts after a tool has run', async () => {
    const tool = { type: 'TOOL_CALL_START', toolName: 'write_file' }
    const { d, calls } = scripted([[tool, busy]])
    const run = async () => {
      for await (const _ of streamModel(
        { target, prompt: 'hi', restartable: true },
        d,
      ))
        void _
    }
    await expect(run()).rejects.toThrow()
    expect(calls()).toBe(1)
  })

  it('leaves errors the request pool already retried, and other errors, alone', async () => {
    for (const message of ['Model busy (503). Try again', 'No auth']) {
      const { d, calls } = scripted([[{ type: 'RUN_ERROR', message }]])
      await expect(runModelText({ target, prompt: 'hi' }, d)).rejects.toThrow()
      expect(calls()).toBe(1)
    }
  })

  it('stops waiting when aborted', async () => {
    const ac = new AbortController()
    const { d, calls } = scripted([[busy]])
    d.sleep = async () => ac.abort()
    await expect(
      runModelText({ target, prompt: 'hi', signal: ac.signal }, d),
    ).rejects.toThrow()
    expect(calls()).toBe(1)
  })
})

describe('runModelText router fallback', () => {
  const busy = { type: 'RUN_ERROR', message: 'The model is overloaded' }
  const text = { type: 'TEXT_MESSAGE_CONTENT', delta: 'from router' }

  function byModel(routerRun: unknown[]) {
    const asked: string[] = []
    const d: ModelRunDeps = {
      loadKey: () => 'k',
      sleep: async () => {},
      runAgent: async function* (options) {
        asked.push(options.model)
        const run = options.model === 'openrouter/free' ? routerRun : [busy]
        for (const c of run) yield c as never
      },
    }
    return { d, asked }
  }

  it('asks the Free Models Router once the picked model stays busy', async () => {
    const { d, asked } = byModel([text])
    const used: string[] = []
    const notes: string[] = []
    const out = await runModelText(
      {
        target,
        prompt: 'hi',
        onNote: (n) => notes.push(n),
        onRouterFallback: (t) => used.push(t.modelId),
      },
      d,
    )
    expect(out).toBe('from router')
    expect(used).toEqual(['openrouter/free'])
    expect(asked.filter((m) => m === 'a/b:free')).toHaveLength(
      BUSY_RETRY_WAITS_MS.length + 1,
    )
    expect(asked.at(-1)).toBe('openrouter/free')
    expect(notes).toContain(ROUTER_FALLBACK_NOTE)
    expect(notes.at(-1)).toBe('')
  })

  it('reports the picked model’s failure when the router fails too', async () => {
    const { d } = byModel([
      { type: 'RUN_ERROR', message: 'Rate limited (429). daily quota' },
    ])
    const used: string[] = []
    await expect(
      runModelText(
        { target, prompt: 'hi', onRouterFallback: (t) => used.push(t.modelId) },
        d,
      ),
    ).rejects.toThrow('overloaded')
    expect(used).toEqual([])
  })

  it('stays on the picked model without the option, for other providers, and for other errors', async () => {
    const plain = byModel([text])
    await expect(
      runModelText({ target, prompt: 'hi' }, plain.d),
    ).rejects.toThrow('overloaded')
    expect(plain.asked).not.toContain('openrouter/free')

    const groq = byModel([text])
    await expect(
      runModelText(
        {
          target: { providerId: 'groq', modelId: 'x' },
          prompt: 'hi',
          onRouterFallback: () => {},
        },
        groq.d,
      ),
    ).rejects.toThrow('overloaded')
    expect(groq.asked).not.toContain('openrouter/free')

    const asked: string[] = []
    const auth: ModelRunDeps = {
      loadKey: () => 'k',
      runAgent: async function* (options) {
        asked.push(options.model)
        yield { type: 'RUN_ERROR', message: 'Unauthorized (401)' } as never
      },
    }
    await expect(
      runModelText({ target, prompt: 'hi', onRouterFallback: () => {} }, auth),
    ).rejects.toThrow('401')
    expect(asked).toEqual(['a/b:free'])
  })
})

describe('routerFallbackFor', () => {
  const busy = new Error('The model is overloaded')
  it('offers the router for a busy OpenRouter model', () => {
    expect(
      routerFallbackFor(busy, {
        providerId: 'openrouter',
        modelId: 'a/b:free',
      }),
    ).toEqual({ providerId: 'openrouter', modelId: 'openrouter/free' })
  })
  it('does not offer the router for itself, other providers or other errors', () => {
    expect(
      routerFallbackFor(busy, {
        providerId: 'openrouter',
        modelId: 'openrouter/free',
      }),
    ).toBeNull()
    expect(
      routerFallbackFor(busy, { providerId: 'groq', modelId: 'x' }),
    ).toBeNull()
    expect(
      routerFallbackFor(new Error('401 Unauthorized: invalid api key'), {
        providerId: 'openrouter',
        modelId: 'a/b:free',
      }),
    ).toBeNull()
  })
})
