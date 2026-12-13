/**
 * Shared plumbing for model requests. Every page (chat, arena, roundtable,
 * gallery, study, review, dev) sends its HTTP calls through one pool so that
 * parallel requests cooperate instead of tripping over each other:
 *
 * - caps on how many requests run at once, per provider and per model, with a
 *   first-come queue for the rest;
 * - a short gap between request starts, so a burst does not land in one tick;
 * - one shared cooldown per model: when a model answers 429/503, everything
 *   headed to that model waits, not just the request that was refused;
 * - bounded retries for refusals that clear up on their own (429, 5xx, dropped
 *   connections), honouring `Retry-After`;
 * - a watchdog that fails a response which stops sending data, so nothing
 *   spins forever.
 */

export type WaitReason = 'queued' | 'rate-limit' | 'busy' | 'network'

export type WaitInfo = {
  reason: WaitReason
  /** How long the request will wait, when known (0 = until a slot frees). */
  waitMs: number
  /** 1-based number of the attempt that will run after the wait. */
  attempt: number
}

export type FailureInfo = {
  reason: 'rate-limit' | 'busy' | 'network' | 'stalled' | 'http'
  status?: number
  /** Seconds the server asked us to wait, when it said. */
  retryAfterSeconds?: number
  /** The provider's own words, when the body had any. */
  upstream?: string
}

export type PoolRequest = {
  /** Requests sharing a provider share its concurrency cap. */
  provider: string
  /** Requests sharing a model share its cap and its cooldown. */
  model: string
  signal?: AbortSignal
  /** Called whenever the request has to wait (queue, cooldown, retry). */
  onWait?: (info: WaitInfo) => void
  /** Called when the request is running again after a wait. */
  onResume?: () => void
  /** Called with the reason when the pool gives up on the request. */
  onFailure?: (info: FailureInfo) => void
}

export type PoolConfig = {
  maxPerProvider: number
  maxPerModel: number
  /** Minimum gap between two request starts on one provider. */
  staggerMs: number
  /** Attempts per request, counting the first. */
  maxAttempts: number
  /** Longest single wait we sit through silently; longer ones fail fast. */
  maxRetryWaitMs: number
  /** First retry delay when the server gives none; doubles each attempt. */
  baseBackoffMs: number
  /** How long to wait for response headers before calling it a dead line. */
  connectTimeoutMs: number
  /** How long a streaming body may go quiet before it is failed. */
  idleTimeoutMs: number
  fetch: typeof fetch
  now: () => number
  random: () => number
}

export const DEFAULT_POOL_CONFIG: Omit<PoolConfig, 'fetch' | 'now' | 'random'> =
  {
    maxPerProvider: 8,
    maxPerModel: 5,
    staggerMs: 150,
    maxAttempts: 4,
    maxRetryWaitMs: 15_000,
    baseBackoffMs: 1_500,
    connectTimeoutMs: 60_000,
    idleTimeoutMs: 90_000,
  }

const BUSY_STATUSES = new Set([408, 500, 502, 503, 504, 520, 522, 524, 529])

export class RequestStalledError extends Error {
  constructor(seconds: number) {
    super(
      `The model stopped responding (no data for ${seconds}s). Retry to try again.`,
    )
    this.name = 'RequestStalledError'
  }
}

function abortError(signal?: AbortSignal): unknown {
  return (
    signal?.reason ?? new DOMException('The request was aborted', 'AbortError')
  )
}

function isAbort(error: unknown): boolean {
  return (
    !!error &&
    typeof error === 'object' &&
    ['AbortError', 'RequestAbortedError', 'APIUserAbortError'].includes(
      (error as { name?: string }).name ?? '',
    )
  )
}

/** Seconds to wait according to the response headers, if they say. */
export function retryAfterFromHeaders(
  headers: Headers,
  now: number,
): number | undefined {
  const raw = headers.get('retry-after')
  if (raw) {
    const n = Number(raw)
    if (Number.isFinite(n) && n >= 0) return n
    const date = Date.parse(raw)
    if (Number.isFinite(date)) return Math.max(0, (date - now) / 1000)
  }
  // OpenRouter: epoch milliseconds of the next window.
  const reset = Number(headers.get('x-ratelimit-reset'))
  if (Number.isFinite(reset) && reset > 0) {
    const ms = reset > 1e11 ? reset - now : reset * 1000 - now
    if (ms > 0) return ms / 1000
  }
  return undefined
}

/** "retry after 30", "try again in 12.5s": waits spelled out in prose. */
function sayRetryAfter(message: string): number | undefined {
  const m =
    /retry[- ]after[:\s]+(\d+(?:\.\d+)?)/i.exec(message) ??
    /(?:try|retry) again in (\d+(?:\.\d+)?)\s*s/i.exec(message)
  return m ? Number(m[1]) : undefined
}

type ErrorBody = { upstream?: string; retryAfterSeconds?: number }

/** Pulls the human message (and any reset time) out of an error body. */
export function readErrorBody(text: string, now: number): ErrorBody {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    const trimmed = text.trim()
    if (!trimmed || trimmed.startsWith('<')) return {}
    const said = sayRetryAfter(trimmed)
    return {
      upstream: trimmed.slice(0, 300),
      ...(said !== undefined ? { retryAfterSeconds: said } : {}),
    }
  }
  const root = (data ?? {}) as Record<string, unknown>
  const err = (
    root.error && typeof root.error === 'object' ? root.error : root
  ) as Record<string, unknown>
  const out: ErrorBody = {}
  let message = typeof err.message === 'string' ? err.message : ''
  const meta = (err.metadata ?? {}) as Record<string, unknown>
  // OpenRouter wraps the provider's own error as a JSON string.
  if (typeof meta.raw === 'string') {
    let inner = meta.raw
    try {
      const parsed = JSON.parse(meta.raw) as Record<string, unknown>
      const e = (
        parsed.error && typeof parsed.error === 'object' ? parsed.error : parsed
      ) as Record<string, unknown>
      if (typeof e.message === 'string') inner = e.message
    } catch {
      // Plain text is fine as it is.
    }
    if (
      inner.trim() &&
      (!message || /^provider returned error$/i.test(message))
    )
      message = inner.trim()
  }
  // A request bigger than the provider's free per-minute allowance: the
  // long quota text hides the one fact that matters, so keep just that.
  if (/input[_ ]tokens?[_ ](count|per[_ ]minute)/i.test(message))
    message = INPUT_TOKEN_LIMIT_TEXT
  if (message) out.upstream = message.slice(0, 300)
  const said = sayRetryAfter(message)
  if (said !== undefined) out.retryAfterSeconds = said
  const headers = meta.headers as Record<string, unknown> | undefined
  if (headers && typeof headers === 'object') {
    const h = new Headers()
    for (const [k, v] of Object.entries(headers)) {
      if (typeof v === 'string' || typeof v === 'number') h.set(k, String(v))
    }
    const s = retryAfterFromHeaders(h, now)
    if (s !== undefined) out.retryAfterSeconds = s
  }
  return out
}

/** Understood by `classifyChatError`. */
export const INPUT_TOKEN_LIMIT_TEXT =
  'Input tokens per minute limit exceeded on the free tier'

/** Daily caps and empty wallets do not clear up by waiting a few seconds. */
function isHardLimit(upstream: string | undefined): boolean {
  return (
    !!upstream &&
    /per[- ]day|daily|quota|insufficient|credits|billing|tokens per minute/i.test(
      upstream,
    )
  )
}

/** One line for the UI that `classifyChatError` also understands. */
export function describeFailure(info: FailureInfo): string {
  const said = info.upstream ? ` ${info.upstream.replace(/\.?$/, '.')}` : ''
  const after =
    info.retryAfterSeconds !== undefined && info.retryAfterSeconds > 0
      ? ` Retry after ${Math.ceil(info.retryAfterSeconds)}s.`
      : ''
  switch (info.reason) {
    case 'rate-limit':
      return `Rate limited (429).${said}${after}`
    case 'busy':
      return `Model busy (${info.status ?? 503}).${said} Try again in a moment or pick another model.`
    case 'stalled':
      return 'The model stopped responding. Retry to try again.'
    case 'network':
      return 'Network error: could not reach the provider.'
    case 'http':
      return `Request failed (${info.status ?? 'error'}).${said}`
  }
}

type Waiter = {
  req: PoolRequest
  notBefore: number
  attempt: number
  reason: WaitReason
  start: () => void
  announced: boolean
}

export type RequestPool = {
  fetch: (
    input: Parameters<typeof fetch>[0],
    init: RequestInit | undefined,
    req: PoolRequest,
  ) => Promise<Response>
  /** Live counts, for tests and debugging. */
  stats: () => { active: number; queued: number }
}

export function createRequestPool(
  overrides: Partial<PoolConfig> = {},
): RequestPool {
  const cfg: PoolConfig = {
    ...DEFAULT_POOL_CONFIG,
    fetch: (input, init) => fetch(input, init),
    now: () => Date.now(),
    random: () => Math.random(),
    ...overrides,
  }

  const activeByProvider = new Map<string, number>()
  const activeByModel = new Map<string, number>()
  const cooldownUntil = new Map<string, number>()
  const nextStart = new Map<string, number>()
  const queue: Waiter[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  let active = 0

  const modelKey = (r: PoolRequest) => `${r.provider}\n${r.model}`
  const bump = (map: Map<string, number>, key: string, by: number) => {
    const next = (map.get(key) ?? 0) + by
    if (next <= 0) map.delete(key)
    else map.set(key, next)
  }

  /** When this waiter may start: 0 = now, Infinity = needs a free slot. */
  const readyAt = (w: Waiter, now: number): number => {
    const mk = modelKey(w.req)
    const at = Math.max(
      w.notBefore,
      cooldownUntil.get(mk) ?? 0,
      nextStart.get(w.req.provider) ?? 0,
    )
    if (at > now) return at
    if ((activeByProvider.get(w.req.provider) ?? 0) >= cfg.maxPerProvider)
      return Infinity
    if ((activeByModel.get(mk) ?? 0) >= cfg.maxPerModel) return Infinity
    return 0
  }

  const pump = () => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    const now = cfg.now()
    let wake = Infinity
    // Models that already have someone waiting keep their order.
    // Value: when the first waiter of that model can start.
    const blocked = new Map<string, number>()
    for (let i = 0; i < queue.length;) {
      const w = queue[i]
      const mk = modelKey(w.req)
      const ahead = blocked.get(mk)
      const at = ahead !== undefined ? Infinity : readyAt(w, now)
      if (at === 0) {
        queue.splice(i, 1)
        bump(activeByProvider, w.req.provider, 1)
        bump(activeByModel, mk, 1)
        active++
        nextStart.set(w.req.provider, now + cfg.staggerMs)
        if (w.announced) w.req.onResume?.()
        w.start()
        continue
      }
      if (ahead === undefined) blocked.set(mk, at)
      if (!w.announced) {
        w.announced = true
        const waitMs = Number.isFinite(at) ? Math.max(0, at - now) : 0
        // A few ms of stagger is not worth telling anyone about, and neither
        // is standing behind a request that is itself about to start.
        const behindBrief = ahead !== undefined && ahead - now <= 1000
        if (
          w.reason !== 'queued' ||
          (!Number.isFinite(at) && !behindBrief) ||
          (Number.isFinite(at) && waitMs > 1000)
        ) {
          w.req.onWait?.({
            reason: Number.isFinite(at) ? w.reason : 'queued',
            waitMs,
            attempt: w.attempt,
          })
        } else {
          w.announced = false
        }
      }
      if (at < wake) wake = at
      i++
    }
    if (Number.isFinite(wake)) {
      timer = setTimeout(pump, Math.max(1, wake - now))
    }
  }

  const acquire = (
    req: PoolRequest,
    attempt: number,
    reason: WaitReason,
    notBefore: number,
  ): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      if (req.signal?.aborted) {
        reject(abortError(req.signal))
        return
      }
      const onAbort = () => {
        const i = queue.indexOf(waiter)
        if (i >= 0) queue.splice(i, 1)
        reject(abortError(req.signal))
        pump()
      }
      const waiter: Waiter = {
        req,
        attempt,
        reason,
        notBefore,
        announced: false,
        start: () => {
          req.signal?.removeEventListener('abort', onAbort)
          resolve()
        },
      }
      req.signal?.addEventListener('abort', onAbort, { once: true })
      // Retries go back to the front: they have waited longest.
      if (attempt > 1) queue.unshift(waiter)
      else queue.push(waiter)
      pump()
    })

  const release = (req: PoolRequest) => {
    bump(activeByProvider, req.provider, -1)
    bump(activeByModel, modelKey(req), -1)
    active--
    pump()
  }

  const cool = (req: PoolRequest, until: number) => {
    const mk = modelKey(req)
    if (until > (cooldownUntil.get(mk) ?? 0)) cooldownUntil.set(mk, until)
  }

  /** Hands the body on, frees the slot when it ends, fails it if it stalls. */
  const guardBody = (res: Response, req: PoolRequest): Response => {
    const body = res.body
    if (!body) {
      release(req)
      return res
    }
    const reader = body.getReader()
    let released = false
    let idle: ReturnType<typeof setTimeout> | undefined
    const done = () => {
      if (idle !== undefined) clearTimeout(idle)
      idle = undefined
      if (released) return
      released = true
      req.signal?.removeEventListener('abort', onAbort)
      release(req)
    }
    // Why the body was cut short (stall or abort), if it was.
    let stalled: unknown
    const onAbort = () => {
      stalled = abortError(req.signal)
      done()
      void reader.cancel(stalled).catch(() => {})
    }
    const arm = () => {
      if (idle !== undefined) clearTimeout(idle)
      if (released) return
      idle = setTimeout(() => {
        stalled = new RequestStalledError(Math.round(cfg.idleTimeoutMs / 1000))
        req.onFailure?.({ reason: 'stalled' })
        done()
        void reader.cancel(stalled).catch(() => {})
      }, cfg.idleTimeoutMs)
    }
    if (req.signal?.aborted) onAbort()
    else req.signal?.addEventListener('abort', onAbort, { once: true })
    arm()
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done: end, value } = await reader.read()
          if (stalled) throw stalled
          if (end) {
            done()
            controller.close()
            return
          }
          arm()
          controller.enqueue(value)
        } catch (error) {
          done()
          controller.error(stalled ?? error)
        }
      },
      cancel(reason) {
        done()
        return reader.cancel(reason)
      },
    })
    return new Response(stream, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    })
  }

  const attemptFetch = async (
    input: Parameters<typeof fetch>[0],
    init: RequestInit | undefined,
    req: PoolRequest,
  ): Promise<Response> => {
    // Give up on a connection that never answers.
    const connect = new AbortController()
    let timedOut = false
    const onAbort = () => connect.abort(abortError(req.signal))
    req.signal?.addEventListener('abort', onAbort, { once: true })
    const inner =
      input instanceof Request ? input.signal : (init?.signal ?? undefined)
    const onInner = () => connect.abort(abortError(inner))
    if (inner?.aborted) onInner()
    else inner?.addEventListener('abort', onInner, { once: true })
    const t = setTimeout(() => {
      timedOut = true
      connect.abort()
    }, cfg.connectTimeoutMs)
    try {
      // A Request can only be sent once, so each attempt sends a copy.
      return input instanceof Request
        ? await cfg.fetch(input.clone(), { signal: connect.signal })
        : await cfg.fetch(input, { ...init, signal: connect.signal })
    } catch (error) {
      if (timedOut) throw new TypeError('Failed to fetch (connect timeout)')
      throw error
    } finally {
      clearTimeout(t)
      req.signal?.removeEventListener('abort', onAbort)
      inner?.removeEventListener('abort', onInner)
    }
  }

  const poolFetch: RequestPool['fetch'] = async (input, init, req) => {
    let reason: WaitReason = 'queued'
    let notBefore = 0
    for (let attempt = 1; ; attempt++) {
      await acquire(req, attempt, reason, notBefore)
      const last = attempt >= cfg.maxAttempts
      const backoff =
        cfg.baseBackoffMs * 2 ** (attempt - 1) * (0.75 + cfg.random() * 0.5)
      let res: Response
      try {
        res = await attemptFetch(input, init, req)
      } catch (error) {
        release(req)
        if (req.signal?.aborted || isAbort(error)) throw error
        if (last) {
          req.onFailure?.({ reason: 'network' })
          throw error
        }
        reason = 'network'
        notBefore = cfg.now() + backoff
        continue
      }

      if (res.ok) {
        // A provider can answer 200 and then say "overloaded" as the first
        // event of the stream. Treat that like the HTTP refusal it is.
        try {
          const peeked = await peekStreamRefusal(
            res,
            cfg.connectTimeoutMs,
            req.signal,
          )
          if (!peeked.refusal) return guardBody(peeked.res, req)
          res = new Response(peeked.refusal.text, {
            status: peeked.refusal.status,
            headers: { 'content-type': 'application/json' },
          })
        } catch (error) {
          release(req)
          throw error
        }
      }

      const limited = res.status === 429
      if (!limited && !BUSY_STATUSES.has(res.status)) {
        release(req)
        // Keep the status and the provider's words: SDKs tend to lose them.
        const text = await res.text().catch(() => '')
        req.onFailure?.({
          reason: 'http',
          status: res.status,
          upstream: readErrorBody(text, cfg.now()).upstream,
        })
        return new Response(text, {
          status: res.status,
          statusText: res.statusText,
          headers: res.headers,
        })
      }

      // Refused. Read why (the body is small) and decide whether to wait.
      const now = cfg.now()
      const text = await res.text().catch(() => '')
      const body = readErrorBody(text, now)
      const retryAfterSeconds =
        retryAfterFromHeaders(res.headers, now) ?? body.retryAfterSeconds
      const waitMs =
        retryAfterSeconds !== undefined
          ? Math.max(retryAfterSeconds * 1000, 500)
          : backoff
      const info: FailureInfo = {
        reason: limited ? 'rate-limit' : 'busy',
        status: res.status,
        retryAfterSeconds,
        upstream: body.upstream,
      }
      // Slow every request to this model down, not only this one.
      cool(req, now + Math.min(waitMs, cfg.maxRetryWaitMs))
      release(req)
      const giveUp =
        last ||
        waitMs > cfg.maxRetryWaitMs ||
        (limited && isHardLimit(body.upstream))
      if (giveUp) {
        req.onFailure?.(info)
        return new Response(text, {
          status: res.status,
          statusText: res.statusText,
          headers: res.headers,
        })
      }
      if (req.signal?.aborted) throw abortError(req.signal)
      reason = info.reason === 'rate-limit' ? 'rate-limit' : 'busy'
      notBefore = now + waitMs
    }
  }

  return {
    fetch: poolFetch,
    stats: () => ({ active, queued: queue.length }),
  }
}

const STREAM_BUSY_TEXT =
  /overloaded|high demand|temporarily unavailable|currently unavailable|service unavailable|model is busy/i
const PEEK_MAX_BYTES = 8_192

/**
 * Reads the start of an event stream. If its first event is an error that
 * says "rate limited" or "busy", returns it as a refusal (and hangs up);
 * otherwise returns a response that replays what was read.
 */
export async function peekStreamRefusal(
  res: Response,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ res: Response; refusal?: { status: number; text: string } }> {
  const type = res.headers.get('content-type') ?? ''
  if (!res.body || !type.includes('text/event-stream')) return { res }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  let ended = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs)
  })
  // The first complete `data:` line, skipping comments (keep-alives).
  const firstData = (): string | undefined => {
    const lines = text.split('\n')
    lines.pop() // possibly incomplete
    return lines
      .find((l) => l.startsWith('data:'))
      ?.slice(5)
      .trim()
  }
  let data: string | undefined
  let pending: ReturnType<typeof reader.read> | undefined
  const onAbort = () => {
    void reader.cancel(abortError(signal)).catch(() => {})
  }
  if (signal?.aborted) onAbort()
  else signal?.addEventListener('abort', onAbort, { once: true })
  try {
    while (data === undefined && !ended && bytes < PEEK_MAX_BYTES) {
      pending = reader.read()
      const next = await Promise.race([pending, timeout])
      if (signal?.aborted) throw abortError(signal)
      if (next === 'timeout') break
      pending = undefined
      if (next.done) {
        ended = true
        break
      }
      chunks.push(next.value)
      bytes += next.value.byteLength
      text += decoder.decode(next.value, { stream: true })
      data = firstData()
    }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }

  if (data && data !== '[DONE]') {
    try {
      const event = JSON.parse(data) as { error?: unknown }
      const err = event.error
      if (err && typeof err === 'object') {
        const { code, message } = err as { code?: unknown; message?: unknown }
        const n = Number(code)
        const status =
          n === 429 || BUSY_STATUSES.has(n)
            ? n
            : typeof message === 'string' && STREAM_BUSY_TEXT.test(message)
              ? 503
              : undefined
        if (status !== undefined) {
          void reader.cancel().catch(() => {})
          return {
            res,
            refusal: { status, text: JSON.stringify({ error: err }) },
          }
        }
      }
    } catch {
      // Not JSON: an ordinary stream, pass it on.
    }
  }

  let i = 0
  const replay = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (i < chunks.length) return controller.enqueue(chunks[i++])
      if (ended) return controller.close()
      const { done, value } = await (pending ?? reader.read())
      pending = undefined
      if (done) controller.close()
      else controller.enqueue(value)
    },
    cancel: (reason) => reader.cancel(reason),
  })
  return {
    res: new Response(replay, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    }),
  }
}

/** The one pool the whole app shares. */
export const requestPool = createRequestPool()

/** Short status line for a waiting request, e.g. under a streaming column. */
export function describeWait(info: WaitInfo): string {
  const s = Math.max(1, Math.ceil(info.waitMs / 1000))
  switch (info.reason) {
    case 'queued':
      return 'Waiting for a free slot…'
    case 'rate-limit':
      return `Rate limited, retrying in ${s}s…`
    case 'busy':
      return `Model busy, retrying in ${s}s…`
    case 'network':
      return `Connection dropped, retrying in ${s}s…`
  }
}
