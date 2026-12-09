export type ChatErrorKind =
  | 'auth'
  | 'rate-limit'
  | 'busy'
  | 'timeout'
  | 'credits'
  | 'model-unavailable'
  | 'network'
  | 'stream'
  | 'unknown'

const MODEL_UNAVAILABLE =
  /only available on|no endpoints found for|not a valid model|model[_ ]not[_ ]found|\bmodels?[\s/:]+\S+\s+(?:is\s+|has been\s+)?(?:not found|does not exist|no longer available|not available|deprecated|decommissioned)/i

const BUSY_STATUS = new Set([408, 502, 503, 504, 529])
const MODEL_BUSY =
  /model busy \(\d+\)|high demand|overloaded|temporarily unavailable|currently unavailable|service unavailable/i
const INPUT_TOKEN_LIMIT =
  /input[_ ]tokens?[_ ](count|per[_ ]minute)|input tokens per minute/i
const DAILY_LIMIT = /per[- ]day|daily (limit|quota)|requests per day/i

export type ChatErrorInfo = {
  kind: ChatErrorKind
  title: string
  detail: string
  /** Seconds to wait before retrying, when the server said so. */
  retryAfterSeconds?: number
  /** Whether the key/OAuth modal is the way to fix this. */
  needsReconnect: boolean
}

function num(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value) : value
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined
}

function readStatus(err: unknown, depth = 0): number | undefined {
  if (!err || typeof err !== 'object' || depth > 2) return undefined
  const o = err as Record<string, unknown>
  for (const k of ['status', 'statusCode', 'code']) {
    const n = num(o[k])
    if (n !== undefined && n >= 100 && n < 600) return n
  }
  const fromResponse = readStatus(o.response, depth + 1)
  if (fromResponse !== undefined) return fromResponse
  const fromError = readStatus(o.error, depth + 1)
  if (fromError !== undefined) return fromError
  return readStatus(o.cause, depth + 1)
}

function readHeader(err: unknown, name: string): string | undefined {
  if (!err || typeof err !== 'object') return undefined
  const o = err as Record<string, unknown>
  for (const holder of [
    o.headers,
    (o.response as Record<string, unknown> | undefined)?.headers,
  ]) {
    if (!holder) continue
    if (typeof (holder as Headers).get === 'function') {
      const v = (holder as Headers).get(name)
      if (v) return v
    } else if (typeof holder === 'object') {
      const v = (holder as Record<string, unknown>)[name]
      if (typeof v === 'string') return v
    }
  }
  return undefined
}

function readRetryAfter(err: unknown, message: string): number | undefined {
  const header = readHeader(err, 'retry-after')
  const fromHeader = num(header)
  if (fromHeader !== undefined && fromHeader >= 0) return Math.ceil(fromHeader)
  const match = /retry[- ]after[:\s]+(\d+(?:\.\d+)?)/i.exec(message)
  return match ? Math.ceil(Number(match[1])) : undefined
}

function statusFromMessage(message: string): number | undefined {
  const match = /\b(401|402|403|429)\b/.exec(message)
  return match ? Number(match[1]) : undefined
}

export function formatRetryAfter(seconds: number): string {
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.ceil(seconds / 60)
  return `${minutes}m`
}

/** When Retry may be clicked again; null when the server gave no wait. */
export function retryReadyAt(
  now: number,
  retryAfterSeconds: number | undefined,
): number | null {
  if (
    retryAfterSeconds == null ||
    !Number.isFinite(retryAfterSeconds) ||
    retryAfterSeconds <= 0
  ) {
    return null
  }
  return now + Math.ceil(retryAfterSeconds) * 1000
}

export function retryRemainingMs(now: number, readyAt: number | null): number {
  if (readyAt == null) return 0
  return Math.max(0, readyAt - now)
}

/** Button label while a rate-limit window is still open. */
export function retryButtonLabel(remainingMs: number): string {
  if (remainingMs <= 0) return 'Retry'
  const seconds = Math.max(1, Math.ceil(remainingMs / 1000))
  return `Retry in ${formatRetryAfter(seconds)}`
}

/**
 * Maps an error from the chat stream to a user-facing state. `hasPartialResponse`
 * means an assistant reply had already started streaming when it failed.
 */
export function classifyChatError(
  error: unknown,
  options: { hasPartialResponse?: boolean; providerName?: string } = {},
): ChatErrorInfo {
  const provider = options.providerName ?? 'OpenRouter'
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : ''
  const status = readStatus(error) ?? statusFromMessage(message)

  // Some providers answer 403 for models gated to other apps.
  const modelGone =
    !options.hasPartialResponse && MODEL_UNAVAILABLE.test(message)
  if ((status === 401 || status === 403) && !modelGone) {
    return {
      kind: 'auth',
      title: `${provider} key rejected`,
      detail: `Your ${provider} key is invalid, expired or revoked. Reconnect ${provider} to continue.`,
      needsReconnect: true,
    }
  }
  if (status === 402 || /insufficient (credits|funds)/i.test(message)) {
    return {
      kind: 'credits',
      title: `Out of ${provider} credits`,
      detail: `This model needs credits your account does not have. Add credits with ${provider} or pick a free model, then retry.`,
      needsReconnect: false,
    }
  }
  if (status === 429 || /rate.?limit|too many requests/i.test(message)) {
    const retryAfterSeconds = readRetryAfter(error, message)
    if (DAILY_LIMIT.test(message)) {
      return {
        kind: 'rate-limit',
        title: 'Daily limit reached',
        detail: `You have used today's free requests for this model on ${provider}. Pick another model or try again tomorrow.`,
        needsReconnect: false,
      }
    }
    if (INPUT_TOKEN_LIMIT.test(message)) {
      return {
        kind: 'rate-limit',
        title: 'Too much text for this model',
        detail: `This is more text than ${provider} lets this free model read per minute, so waiting will not help. Pick another model, or shorten the chat.`,
        needsReconnect: false,
      }
    }
    return {
      kind: 'rate-limit',
      title: 'Rate limited',
      detail:
        retryAfterSeconds !== undefined
          ? `Too many requests. Try again in ${formatRetryAfter(retryAfterSeconds)}.`
          : 'Too many requests. Wait a moment, then retry.',
      retryAfterSeconds,
      needsReconnect: false,
    }
  }
  if (modelGone) {
    return {
      kind: 'model-unavailable',
      title: 'Model unavailable',
      detail: `${provider} won't serve this model to this app right now, so it was hidden from the list. Pick another model, then retry.`,
      needsReconnect: false,
    }
  }
  if (
    (status !== undefined && BUSY_STATUS.has(status)) ||
    MODEL_BUSY.test(message)
  ) {
    return {
      kind: 'busy',
      title: 'Model is busy',
      detail:
        'This model is overloaded right now. Retry in a moment, or pick another model.',
      needsReconnect: false,
    }
  }
  const name = error instanceof Error ? error.name : ''
  if (name === 'RequestStalledError' || /stopped responding/i.test(message)) {
    return {
      kind: 'timeout',
      title: 'No response',
      detail: 'The model stopped responding. Retry to try again.',
      needsReconnect: false,
    }
  }
  if (
    name === 'TypeError' ||
    name === 'NetworkError' ||
    /failed to fetch|network ?error|load failed|networkerror|offline|ECONN|ENOTFOUND/i.test(
      message,
    )
  ) {
    return {
      kind: 'network',
      title: 'Connection problem',
      detail: `Could not reach ${provider}. Check your connection, then retry.`,
      needsReconnect: false,
    }
  }
  if (options.hasPartialResponse) {
    return {
      kind: 'stream',
      title: 'Response interrupted',
      detail: 'The reply stopped part-way through. Retry to generate it again.',
      needsReconnect: false,
    }
  }
  return {
    kind: 'unknown',
    title: 'Something went wrong',
    detail: message || 'The request failed. Retry to try again.',
    needsReconnect: false,
  }
}
