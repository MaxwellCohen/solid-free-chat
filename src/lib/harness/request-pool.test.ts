import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { classifyChatError } from '../chat-error'
import {
  RequestStalledError,
  createRequestPool,
  describeFailure,
  describeWait,
  readErrorBody,
  retryAfterFromHeaders,
} from './request-pool'
import type { FailureInfo, PoolRequest, WaitInfo } from './request-pool'

const URL_ = 'https://example.test/v1/chat/completions'
const req = (over: Partial<PoolRequest> = {}): PoolRequest => ({
  provider: 'openrouter',
  model: 'm:free',
  ...over,
})
const ok = (text = 'ok') => new Response(text, { status: 200 })
const json = (status: number, body: unknown, headers?: HeadersInit) =>
  new Response(JSON.stringify(body), { status, headers })

/** A response whose body the test feeds by hand. */
function manualBody() {
  let ctl!: ReadableStreamDefaultController<Uint8Array>
  const cancelled = vi.fn()
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      ctl = c
    },
    cancel: cancelled,
  })
  return {
    res: new Response(stream, { status: 200 }),
    push: (s: string) => ctl.enqueue(new TextEncoder().encode(s)),
    close: () => ctl.close(),
    cancelled,
  }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('request pool: concurrency', () => {
  it('never runs more than the per-model cap and queues the rest in order', async () => {
    const bodies: ReturnType<typeof manualBody>[] = []
    const started: number[] = []
    const fetchFn = vi.fn(async (_i: unknown, init?: RequestInit) => {
      started.push(Number((init?.headers as Record<string, string>).n))
      const b = manualBody()
      bodies.push(b)
      return b.res
    })
    const pool = createRequestPool({
      fetch: fetchFn as never,
      maxPerModel: 2,
      staggerMs: 0,
    })
    const waits: WaitInfo[] = []
    const resumed = vi.fn()
    const all = [0, 1, 2, 3].map((n) =>
      pool.fetch(
        URL_,
        { headers: { n: String(n) } },
        req({ onWait: (w) => waits.push(w), onResume: resumed }),
      ),
    )
    await vi.advanceTimersByTimeAsync(10)
    expect(started).toEqual([0, 1])
    expect(pool.stats()).toEqual({ active: 2, queued: 2 })
    expect(waits.some((w) => w.reason === 'queued')).toBe(true)

    // Finishing one body frees one slot for the next in line.
    const first = await all[0]
    bodies[0].close()
    expect(await first.text()).toBe('')
    await vi.advanceTimersByTimeAsync(10)
    expect(started).toEqual([0, 1, 2])
    expect(resumed).toHaveBeenCalled()

    bodies[1].close()
    await (await all[1]).text()
    await vi.advanceTimersByTimeAsync(10)
    expect(started).toEqual([0, 1, 2, 3])
    bodies[2].close()
    bodies[3].close()
    await (await all[2]).text()
    await (await all[3]).text()
    expect(pool.stats()).toEqual({ active: 0, queued: 0 })
  })

  it('caps a provider across models but lets other providers through', async () => {
    const started: string[] = []
    const fetchFn = vi.fn(async (_i: unknown, init?: RequestInit) => {
      started.push((init?.headers as Record<string, string>).n)
      return manualBody().res
    })
    const pool = createRequestPool({
      fetch: fetchFn as never,
      maxPerProvider: 2,
      staggerMs: 0,
    })
    const send = (n: string, r: PoolRequest) =>
      void pool.fetch(URL_, { headers: { n } }, r)
    send('a', req({ model: 'a' }))
    send('b', req({ model: 'b' }))
    send('c', req({ model: 'c' }))
    send('other', req({ provider: 'groq', model: 'a' }))
    await vi.advanceTimersByTimeAsync(10)
    expect(started).toEqual(['a', 'b', 'other'])
  })

  it('spaces request starts on one provider', async () => {
    const at: number[] = []
    const fetchFn = vi.fn(async () => {
      at.push(Date.now())
      return ok()
    })
    const pool = createRequestPool({ fetch: fetchFn as never, staggerMs: 200 })
    const t0 = Date.now()
    const all = [1, 2, 3].map(() => pool.fetch(URL_, undefined, req()))
    await vi.advanceTimersByTimeAsync(1000)
    await Promise.all(all)
    expect(at.map((t) => t - t0)).toEqual([0, 200, 400])
  })

  it('does not announce a wait for requests that are only being spaced out', async () => {
    const waits: WaitInfo[] = []
    const pool = createRequestPool({
      fetch: (async () => ok()) as never,
      staggerMs: 200,
    })
    const all = [1, 2, 3, 4].map(() =>
      pool.fetch(URL_, undefined, req({ onWait: (w) => waits.push(w) })),
    )
    await vi.advanceTimersByTimeAsync(1000)
    await Promise.all(all)
    expect(waits).toEqual([])
  })

  it('drops an aborted request from the queue without sending it', async () => {
    const fetchFn = vi.fn(async () => manualBody().res)
    const pool = createRequestPool({
      fetch: fetchFn as never,
      maxPerModel: 1,
      staggerMs: 0,
    })
    void pool.fetch(URL_, undefined, req())
    const ac = new AbortController()
    const second = pool.fetch(URL_, undefined, req({ signal: ac.signal }))
    const caught = second.catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(5)
    ac.abort()
    expect(((await caught) as Error).name).toBe('AbortError')
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(pool.stats()).toEqual({ active: 1, queued: 0 })
  })

  it('frees the slot when a streaming request is aborted mid-body', async () => {
    const b = manualBody()
    const pool = createRequestPool({ fetch: (async () => b.res) as never })
    const ac = new AbortController()
    const res = await pool.fetch(URL_, undefined, req({ signal: ac.signal }))
    expect(pool.stats().active).toBe(1)
    ac.abort()
    await vi.advanceTimersByTimeAsync(1)
    expect(pool.stats().active).toBe(0)
    expect(b.cancelled).toHaveBeenCalled()
    await expect(res.text()).rejects.toBeTruthy()
  })
})

describe('request pool: retries', () => {
  it('retries a 429 after Retry-After and holds back the whole model meanwhile', async () => {
    const calls: { n: string; t: number }[] = []
    const t0 = Date.now()
    let refused = false
    const fetchFn = vi.fn(async (_i: unknown, init?: RequestInit) => {
      const n = (init?.headers as Record<string, string>).n
      calls.push({ n, t: Date.now() - t0 })
      if (n === 'first' && !refused) {
        refused = true
        return json(
          429,
          { error: { message: 'Rate limit exceeded: free-models-per-min' } },
          { 'retry-after': '4' },
        )
      }
      return ok(n)
    })
    const pool = createRequestPool({ fetch: fetchFn as never, staggerMs: 0 })
    const waits: WaitInfo[] = []
    const failed = vi.fn()
    const first = pool.fetch(
      URL_,
      { headers: { n: 'first' } },
      req({ onWait: (w) => waits.push(w), onFailure: failed }),
    )
    await vi.advanceTimersByTimeAsync(10)
    // Same model: must wait out the cooldown. Other model: goes straight away.
    const same = pool.fetch(URL_, { headers: { n: 'same' } }, req())
    const other = pool.fetch(
      URL_,
      { headers: { n: 'other' } },
      req({ model: 'other:free' }),
    )
    await vi.advanceTimersByTimeAsync(100)
    expect(calls.map((c) => c.n)).toEqual(['first', 'other'])
    await vi.advanceTimersByTimeAsync(5000)
    expect(await (await first).text()).toBe('first')
    expect(await (await same).text()).toBe('same')
    expect(await (await other).text()).toBe('other')
    expect(calls.map((c) => c.n)).toEqual(['first', 'other', 'first', 'same'])
    expect(calls[2].t).toBeGreaterThanOrEqual(4000)
    expect(waits).toEqual([{ reason: 'rate-limit', waitMs: 4000, attempt: 2 }])
    expect(failed).not.toHaveBeenCalled()
  })

  it('retries a busy model with growing backoff, then hands back the 503', async () => {
    const at: number[] = []
    const t0 = Date.now()
    const body = {
      error: {
        message: 'Provider returned error',
        code: 503,
        metadata: {
          raw: JSON.stringify({
            error: { code: 503, message: 'This model is in high demand.' },
          }),
        },
      },
    }
    const fetchFn = vi.fn(async () => {
      at.push(Date.now() - t0)
      return json(503, body)
    })
    const pool = createRequestPool({
      fetch: fetchFn as never,
      staggerMs: 0,
      maxAttempts: 3,
      baseBackoffMs: 1000,
      random: () => 0.5,
    })
    const failures: FailureInfo[] = []
    const waits: WaitInfo[] = []
    const p = pool.fetch(
      URL_,
      undefined,
      req({ onFailure: (f) => failures.push(f), onWait: (w) => waits.push(w) }),
    )
    await vi.advanceTimersByTimeAsync(10_000)
    const res = await p
    expect(res.status).toBe(503)
    expect(at).toEqual([0, 1000, 3000])
    expect(waits.map((w) => w.reason)).toEqual(['busy', 'busy'])
    expect(failures).toEqual([
      {
        reason: 'busy',
        status: 503,
        retryAfterSeconds: undefined,
        upstream: 'This model is in high demand.',
      },
    ])
    // The body is still readable by whoever gets the response.
    expect(await res.json()).toEqual(body)
    expect(pool.stats()).toEqual({ active: 0, queued: 0 })
    const info = classifyChatError(new Error(describeFailure(failures[0])))
    expect(info.kind).toBe('busy')
  })

  it('does not sit through a long Retry-After or a daily limit', async () => {
    const long = vi.fn(async () =>
      json(429, { error: { message: 'slow down' } }, { 'retry-after': '120' }),
    )
    const f1: FailureInfo[] = []
    const r1 = await createRequestPool({ fetch: long as never }).fetch(
      URL_,
      undefined,
      req({ onFailure: (f) => f1.push(f) }),
    )
    expect(r1.status).toBe(429)
    expect(long).toHaveBeenCalledTimes(1)
    expect(f1[0].retryAfterSeconds).toBe(120)
    const shown = classifyChatError(new Error(describeFailure(f1[0])))
    expect(shown.kind).toBe('rate-limit')
    expect(shown.retryAfterSeconds).toBe(120)

    const daily = vi.fn(async () =>
      json(429, {
        error: { message: 'Rate limit exceeded: free-models-per-day' },
      }),
    )
    const f2: FailureInfo[] = []
    const r2 = await createRequestPool({ fetch: daily as never }).fetch(
      URL_,
      undefined,
      req({ onFailure: (f) => f2.push(f) }),
    )
    expect(r2.status).toBe(429)
    expect(daily).toHaveBeenCalledTimes(1)
    expect(classifyChatError(new Error(describeFailure(f2[0]))).title).toBe(
      'Daily limit reached',
    )
  })

  it('does not retry a request over the free input-token allowance, and says so', async () => {
    // The body OpenRouter really returned for a 230k-token request to Gemma.
    const tooBig = vi.fn(async () =>
      json(429, {
        error: {
          message: 'Provider returned error',
          code: 429,
          metadata: {
            raw: JSON.stringify({
              error: {
                code: 429,
                message:
                  'You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit. \n* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 16000, model: gemma-4-31b, description: Generate content input tokens per minute limit exceeded on Free Tier.',
              },
            }),
          },
        },
      }),
    )
    const failures: FailureInfo[] = []
    const res = await createRequestPool({ fetch: tooBig as never }).fetch(
      URL_,
      undefined,
      req({ onFailure: (f) => failures.push(f) }),
    )
    expect(res.status).toBe(429)
    expect(tooBig).toHaveBeenCalledTimes(1)
    const shown = classifyChatError(new Error(describeFailure(failures[0])))
    expect(shown.title).toBe('Too much text for this model')
  })

  it('retries a dropped connection and sends a fresh copy of a Request', async () => {
    const seen: string[] = []
    let n = 0
    const fetchFn = vi.fn(async (input: Request) => {
      seen.push(await input.text())
      if (n++ === 0) throw new TypeError('Failed to fetch')
      return ok('done')
    })
    const pool = createRequestPool({
      fetch: fetchFn as never,
      baseBackoffMs: 100,
      random: () => 0.5,
    })
    const waits: WaitInfo[] = []
    const p = pool.fetch(
      new Request(URL_, { method: 'POST', body: '{"a":1}' }),
      undefined,
      req({ onWait: (w) => waits.push(w) }),
    )
    await vi.advanceTimersByTimeAsync(2000)
    expect(await (await p).text()).toBe('done')
    expect(seen).toEqual(['{"a":1}', '{"a":1}'])
    expect(waits.map((w) => w.reason)).toEqual(['network'])
  })

  it('passes auth and other final errors straight through', async () => {
    const fetchFn = vi.fn(async () => json(401, { error: { message: 'no' } }))
    const failed = vi.fn()
    const pool = createRequestPool({ fetch: fetchFn as never })
    const res = await pool.fetch(URL_, undefined, req({ onFailure: failed }))
    expect(res.status).toBe(401)
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(await res.json()).toEqual({ error: { message: 'no' } })
    // No retry, but the status survives for the error message.
    expect(failed).toHaveBeenCalledWith({
      reason: 'http',
      status: 401,
      upstream: 'no',
    })
    expect(
      classifyChatError(new Error(describeFailure(failed.mock.calls[0][0])))
        .kind,
    ).toBe('auth')
    expect(pool.stats().active).toBe(0)
  })

  it('stops retrying once the caller aborts', async () => {
    const fetchFn = vi.fn(async () => json(503, {}))
    const pool = createRequestPool({ fetch: fetchFn as never })
    const ac = new AbortController()
    const p = pool
      .fetch(URL_, undefined, req({ signal: ac.signal }))
      .catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(50)
    ac.abort()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(((await p) as Error).name).toBe('AbortError')
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(pool.stats()).toEqual({ active: 0, queued: 0 })
  })
})

const sse = (text: string) =>
  new Response(text, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  })

describe('request pool: refusals sent inside a 200 stream', () => {
  it('retries when the stream opens with a busy error', async () => {
    let n = 0
    const fetchFn = vi.fn(async () =>
      ++n === 1
        ? sse(
            ': OPENROUTER PROCESSING\n\ndata: {"error":{"code":502,"message":"Provider returned error"}}\n\n',
          )
        : sse(
            'data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n',
          ),
    )
    const pool = createRequestPool({ fetch: fetchFn as never, staggerMs: 0 })
    const waits: WaitInfo[] = []
    const p = pool.fetch(URL_, {}, req({ onWait: (w) => waits.push(w) }))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await (await p).text()).toContain('"hi"')
    expect(fetchFn).toHaveBeenCalledTimes(2)
    expect(waits.map((w) => w.reason)).toEqual(['busy'])
  })

  it('treats an in-stream 429 as a rate limit', async () => {
    let n = 0
    const fetchFn = vi.fn(async () =>
      ++n === 1
        ? sse(
            'data: {"error":{"code":429,"message":"Rate limit exceeded"}}\n\n',
          )
        : sse('data: {"x":1}\n\n'),
    )
    const pool = createRequestPool({ fetch: fetchFn as never, staggerMs: 0 })
    const waits: WaitInfo[] = []
    const p = pool.fetch(URL_, {}, req({ onWait: (w) => waits.push(w) }))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await (await p).text()).toBe('data: {"x":1}\n\n')
    expect(waits.map((w) => w.reason)).toEqual(['rate-limit'])
  })

  it('passes an ordinary stream through whole, even split across chunks', async () => {
    const b = manualBody()
    const res = new Response(b.res.body, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })
    const pool = createRequestPool({ fetch: (async () => res) as never })
    const p = pool.fetch(URL_, {}, req())
    await vi.advanceTimersByTimeAsync(10)
    b.push(': keep-alive\n\ndata: {"choi')
    b.push('ces":[1]}\n\n')
    await vi.advanceTimersByTimeAsync(10)
    b.push('data: [DONE]\n\n')
    b.close()
    expect(await (await p).text()).toBe(
      ': keep-alive\n\ndata: {"choices":[1]}\n\ndata: [DONE]\n\n',
    )
  })

  it('leaves other in-stream errors for the caller', async () => {
    const body = 'data: {"error":{"code":400,"message":"Bad tool schema"}}\n\n'
    const fetchFn = vi.fn(async () => sse(body))
    const pool = createRequestPool({ fetch: fetchFn as never })
    const p = pool.fetch(URL_, {}, req())
    await vi.advanceTimersByTimeAsync(10)
    expect(await (await p).text()).toBe(body)
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('hands back the refusal once retries run out, and frees the slot', async () => {
    const fetchFn = vi.fn(async () =>
      sse('data: {"error":{"code":503,"message":"Model overloaded"}}\n\n'),
    )
    const pool = createRequestPool({
      fetch: fetchFn as never,
      staggerMs: 0,
      maxAttempts: 2,
    })
    const failures: FailureInfo[] = []
    const p = pool.fetch(URL_, {}, req({ onFailure: (f) => failures.push(f) }))
    await vi.advanceTimersByTimeAsync(60_000)
    const res = await p
    expect(res.status).toBe(503)
    expect(failures).toHaveLength(1)
    // The slot is free again: another request goes straight through.
    const again = pool.fetch(URL_, {}, req())
    await vi.advanceTimersByTimeAsync(60_000)
    expect((await again).status).toBe(503)
  })
})

describe('request pool: watchdog', () => {
  it('fails a body that goes quiet and frees its slot', async () => {
    const b = manualBody()
    const pool = createRequestPool({
      fetch: (async () => b.res) as never,
      idleTimeoutMs: 5000,
    })
    const failures: FailureInfo[] = []
    const res = await pool.fetch(
      URL_,
      undefined,
      req({ onFailure: (f) => failures.push(f) }),
    )
    const reader = res.body!.getReader()
    b.push('hello')
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('hello')
    // Data keeps the watchdog happy…
    await vi.advanceTimersByTimeAsync(4000)
    b.push('again')
    await reader.read()
    await vi.advanceTimersByTimeAsync(4000)
    expect(pool.stats().active).toBe(1)
    // …silence does not.
    const next = reader.read().catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(2000)
    expect(await next).toBeInstanceOf(RequestStalledError)
    expect(failures).toEqual([{ reason: 'stalled' }])
    expect(pool.stats().active).toBe(0)
    expect(classifyChatError(await next).kind).toBe('timeout')
  })

  it('gives up on a connection that never answers', async () => {
    const fetchFn = vi.fn(
      (_i: unknown, init?: RequestInit) =>
        new Promise<Response>((_res, rej) => {
          init?.signal?.addEventListener('abort', () =>
            rej(new DOMException('aborted', 'AbortError')),
          )
        }),
    )
    const pool = createRequestPool({
      fetch: fetchFn as never,
      connectTimeoutMs: 1000,
      maxAttempts: 2,
      baseBackoffMs: 100,
    })
    const failures: FailureInfo[] = []
    const p = pool
      .fetch(URL_, undefined, req({ onFailure: (f) => failures.push(f) }))
      .catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(5000)
    expect((await p) as Error).toBeInstanceOf(TypeError)
    expect(fetchFn).toHaveBeenCalledTimes(2)
    expect(failures).toEqual([{ reason: 'network' }])
    expect(classifyChatError(await p).kind).toBe('network')
  })
})

describe('request pool: helpers', () => {
  it('reads Retry-After in seconds, as a date, and from OpenRouter reset', () => {
    const now = 1_000_000_000_000
    expect(
      retryAfterFromHeaders(new Headers({ 'retry-after': '7' }), now),
    ).toBe(7)
    expect(
      retryAfterFromHeaders(
        new Headers({ 'retry-after': new Date(now + 9000).toUTCString() }),
        now,
      ),
    ).toBe(9)
    expect(
      retryAfterFromHeaders(
        new Headers({ 'x-ratelimit-reset': String(now + 30_000) }),
        now,
      ),
    ).toBe(30)
    expect(retryAfterFromHeaders(new Headers(), now)).toBeUndefined()
  })

  it('finds the provider message and reset time inside an error body', () => {
    const now = 1_000_000_000_000
    expect(
      readErrorBody(
        JSON.stringify({
          error: {
            message: 'Rate limit exceeded: free-models-per-min',
            metadata: {
              headers: { 'X-RateLimit-Reset': String(now + 12_000) },
            },
          },
        }),
        now,
      ),
    ).toEqual({
      upstream: 'Rate limit exceeded: free-models-per-min',
      retryAfterSeconds: 12,
    })
    expect(readErrorBody('<html>502</html>', now)).toEqual({})
    expect(readErrorBody('upstream down', now)).toEqual({
      upstream: 'upstream down',
    })
    expect(
      readErrorBody('Rate limit exceeded, retry after 30', now)
        .retryAfterSeconds,
    ).toBe(30)
    expect(
      readErrorBody(
        JSON.stringify({ error: { message: 'Please try again in 7.5s.' } }),
        now,
      ).retryAfterSeconds,
    ).toBe(7.5)
  })

  it('writes messages the error classifier understands', () => {
    expect(
      classifyChatError(
        new Error(
          describeFailure({
            reason: 'rate-limit',
            status: 429,
            retryAfterSeconds: 12,
            upstream: 'Provider returned error',
          }),
        ),
      ),
    ).toMatchObject({ kind: 'rate-limit', retryAfterSeconds: 12 })
    expect(
      classifyChatError(new Error(describeFailure({ reason: 'stalled' }))).kind,
    ).toBe('timeout')
    expect(
      classifyChatError(new Error(describeFailure({ reason: 'network' }))).kind,
    ).toBe('network')
  })

  it('describes waits in plain words', () => {
    expect(describeWait({ reason: 'queued', waitMs: 0, attempt: 1 })).toBe(
      'Waiting for a free slot…',
    )
    expect(
      describeWait({ reason: 'rate-limit', waitMs: 4200, attempt: 2 }),
    ).toBe('Rate limited, retrying in 5s…')
  })
})
