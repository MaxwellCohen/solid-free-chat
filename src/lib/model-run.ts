/**
 * The one way a feature page asks a model for text.
 *
 * It looks up the saved key, sends the request through the shared request
 * pool (queueing, retries and rate-limit waits happen there), reports why a
 * request is waiting, and turns failures into the same friendly wording on
 * every page. See docs/adding-a-feature.md.
 */
import { classifyChatError } from './chat-error'
import type { ChatErrorInfo } from './chat-error'
import { FREE_MODELS_ROUTER_ID } from './chat-models'
import { describeWait } from './harness/request-pool'
import type { RunAgentOptions } from './harness/run-agent'
import { runAgent as runAgentLazy } from './harness/run-agent-lazy'
import { loadStoredApiKey } from './openrouter-key-storage'
import { getProvider } from './providers'

export type ModelTarget = { providerId: string; modelId: string }

export type ModelRunEvent =
  | { type: 'text'; delta: string }
  /** The model started or finished calling one of `tools`. */
  | { type: 'tool'; phase: 'start' | 'end'; name: string }
  /**
   * The reply broke off and is being asked for again: throw away the text
   * received so far. Only sent when `restartable` is set.
   */
  | { type: 'restart' }
  | {
      type: 'usage'
      promptTokens?: number
      completionTokens?: number
      totalTokens?: number
    }

export type ModelRunOptions = {
  target: ModelTarget
  /** Shorthand for a single user message. Ignored when `messages` is set. */
  prompt?: string
  messages?: unknown[]
  systemPrompt?: string
  temperature?: number
  maxTokens?: number
  tools?: RunAgentOptions['tools']
  /** Extra provider request fields (e.g. reasoning settings). */
  extraModelOptions?: Record<string, unknown>
  /**
   * Allow asking again when a model says "busy" part-way through its text
   * (never after a tool has run). The caller gets a `restart` event and must
   * drop the text it has collected.
   */
  restartable?: boolean
  /** Abort to stop; the request leaves the queue and the stream closes. */
  signal?: AbortSignal
  /**
   * Why nothing is arriving yet ("Waiting for a free slot…", "Rate limited,
   * retrying in 4s…"). Called with '' once the request is moving again.
   */
  onNote?: (note: string) => void
}

/** Injected in tests. */
export type ModelRunDeps = {
  runAgent: typeof runAgentLazy
  loadKey: (providerId: string) => string
  /** Waits between tries when a model says it is busy. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
}

/**
 * Waits before asking again when a model answers "busy" inside an otherwise
 * successful response. The request pool only sees HTTP statuses, so it cannot
 * retry these; free models send them often.
 */
export const BUSY_RETRY_WAITS_MS = [3_000, 8_000]

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve()
    const done = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal?.addEventListener('abort', done, { once: true })
  })
}

/** Busy, and not already retried by the pool (whose errors start this way). */
function isUnretriedBusy(error: unknown): boolean {
  if (classifyChatError(error).kind !== 'busy') return false
  const message = error instanceof Error ? error.message : ''
  return !/^Model busy \(\d+\)/.test(message)
}

const defaultDeps: ModelRunDeps = {
  runAgent: runAgentLazy,
  loadKey: (providerId) => loadStoredApiKey(providerId).key.trim(),
}

/** Thrown before any request is made when the provider has no saved key. */
export class MissingApiKeyError extends Error {
  readonly providerId: string
  constructor(providerId: string) {
    super(
      `Add your ${getProvider(providerId).name} API key on the Chat page first.`,
    )
    this.name = 'MissingApiKeyError'
    this.providerId = providerId
  }
}

/** Streams one model reply. Throws on failure; classify with `modelErrorInfo`. */
export async function* streamModel(
  opts: ModelRunOptions,
  deps: ModelRunDeps = defaultDeps,
): AsyncGenerator<ModelRunEvent> {
  const sleep = deps.sleep ?? abortableSleep
  for (let attempt = 0; ; attempt++) {
    // Asking again is only safe while nothing has been shown or run, or
    // when the caller agreed to drop the text so far and no tool has run.
    let sawText = false
    let sawTool = false
    try {
      for await (const ev of streamOnce(opts, deps)) {
        if (ev.type === 'text') sawText = true
        else if (ev.type === 'tool') sawTool = true
        yield ev
      }
      return
    } catch (e) {
      const wait = BUSY_RETRY_WAITS_MS.at(attempt)
      if (
        sawTool ||
        (sawText && !opts.restartable) ||
        wait === undefined ||
        opts.signal?.aborted ||
        !isUnretriedBusy(e)
      )
        throw e
      opts.onNote?.(`Model busy, retrying in ${Math.round(wait / 1000)}s…`)
      await sleep(wait, opts.signal)
      if (opts.signal?.aborted) throw e
      opts.onNote?.('')
      if (sawText) yield { type: 'restart' }
    }
  }
}

async function* streamOnce(
  opts: ModelRunOptions,
  deps: ModelRunDeps,
): AsyncGenerator<ModelRunEvent> {
  const { providerId, modelId } = opts.target
  const apiKey = deps.loadKey(providerId)
  if (!apiKey) throw new MissingApiKeyError(providerId)
  const note = (text: string) => {
    if (!opts.signal?.aborted) opts.onNote?.(text)
  }
  try {
    for await (const chunk of deps.runAgent({
      apiKey,
      providerId,
      model: modelId,
      messages: opts.messages ?? [{ role: 'user', content: opts.prompt ?? '' }],
      systemPrompt: opts.systemPrompt,
      temperature: opts.temperature,
      maxTokens: opts.maxTokens,
      tools: opts.tools,
      extraModelOptions: opts.extraModelOptions,
      abortSignal: opts.signal,
      onWait: (info) => note(describeWait(info)),
      onResume: () => note(''),
    })) {
      if (chunk.type === 'TEXT_MESSAGE_CONTENT') {
        yield { type: 'text', delta: chunk.delta }
      } else if (chunk.type === 'TOOL_CALL_START') {
        yield { type: 'tool', phase: 'start', name: chunk.toolName }
      } else if (chunk.type === 'TOOL_CALL_END') {
        yield { type: 'tool', phase: 'end', name: chunk.toolName ?? '' }
      } else if (chunk.type === 'RUN_ERROR') {
        const err = new Error(chunk.message)
        // Keep status / code so the error can be classified.
        const nested = chunk.error as unknown
        if (nested && typeof nested === 'object') Object.assign(err, nested)
        throw err
      } else if (chunk.type === 'RUN_FINISHED' && chunk.usage) {
        yield {
          type: 'usage',
          promptTokens: chunk.usage.promptTokens,
          completionTokens: chunk.usage.completionTokens,
          totalTokens: chunk.usage.totalTokens,
        }
      }
    }
  } finally {
    opts.onNote?.('')
  }
}

/** Failures where a different free model may well answer. */
const FALLBACK_KINDS = new Set(['busy', 'rate-limit', 'timeout'])

/** Note shown while the Free Models Router is asked instead. */
export const ROUTER_FALLBACK_NOTE =
  'Model still busy, asking the Free Models Router instead…'

/**
 * The Free Models Router, when it is worth offering instead of `target` after
 * `error`: an OpenRouter model (not the router itself) that stayed busy,
 * limited or silent. Otherwise null.
 */
export function routerFallbackFor(
  error: unknown,
  target: ModelTarget,
): ModelTarget | null {
  if (
    target.providerId !== 'openrouter' ||
    target.modelId === FREE_MODELS_ROUTER_ID ||
    !FALLBACK_KINDS.has(classifyChatError(error).kind)
  )
    return null
  return { providerId: target.providerId, modelId: FREE_MODELS_ROUTER_ID }
}

async function collectText(
  opts: ModelRunOptions & { onText?: (soFar: string) => void },
  deps: ModelRunDeps,
): Promise<string> {
  let text = ''
  for await (const ev of streamModel({ ...opts, restartable: true }, deps)) {
    if (ev.type === 'restart') text = ''
    else if (ev.type === 'text') text += ev.delta
    else continue
    opts.onText?.(text)
  }
  return text
}

/**
 * Collects the whole reply. `onText` gets the text so far after every delta.
 *
 * With `onRouterFallback`, an OpenRouter model that stays busy or limited
 * after its retries is replaced once by the Free Models Router, which picks
 * whichever free model has room. The callback fires when that reply is used,
 * so the page can say which model answered.
 */
export async function runModelText(
  opts: ModelRunOptions & {
    onText?: (soFar: string) => void
    onRouterFallback?: (target: ModelTarget) => void
  },
  deps: ModelRunDeps = defaultDeps,
): Promise<string> {
  try {
    return await collectText(opts, deps)
  } catch (error) {
    const router = routerFallbackFor(error, opts.target)
    if (!opts.onRouterFallback || opts.signal?.aborted || !router) throw error
    opts.onText?.('')
    try {
      const text = await collectText(
        {
          ...opts,
          target: router,
          onNote: (note) => opts.onNote?.(note || ROUTER_FALLBACK_NOTE),
        },
        deps,
      )
      opts.onNote?.('')
      opts.onRouterFallback(router)
      return text
    } catch {
      opts.onNote?.('')
      // The first failure names the model the person picked.
      throw error
    }
  }
}

/** Classifies a failure from `streamModel` / `runModelText`. */
export function modelErrorInfo(
  error: unknown,
  providerId?: string,
): ChatErrorInfo {
  const providerName = getProvider(providerId).name
  if (error instanceof MissingApiKeyError) {
    return {
      kind: 'auth',
      title: 'API key needed',
      detail: error.message,
      needsReconnect: true,
    }
  }
  const info = classifyChatError(error, { providerName })
  // Some adapters surface HTTP 401/403 as this opaque string with no status.
  if (
    info.kind === 'unknown' &&
    /response validation failed/i.test(info.detail)
  ) {
    return {
      ...info,
      title: `${providerName} rejected the request`,
      detail: 'Check your API key, or wait and retry if you were rate limited.',
    }
  }
  return info
}

function looksRaw(detail: string): boolean {
  return (
    /^\s*[{[]/.test(detail) ||
    /"error"\s*:/i.test(detail) ||
    /stack|at\s+\S+\s+\(/i.test(detail) ||
    detail.length > 240
  )
}

/** Short text for a small space (a column, a turn): never raw JSON or stacks. */
export function briefErrorText(info: ChatErrorInfo): string {
  if (info.kind === 'unknown' && looksRaw(info.detail)) return info.title
  return info.detail
}

/** One or two friendly sentences for an error banner. */
export function modelErrorMessage(error: unknown, providerId?: string): string {
  const info = modelErrorInfo(error, providerId)
  if (info.kind === 'unknown' && looksRaw(info.detail)) return `${info.title}.`
  if (error instanceof MissingApiKeyError) return info.detail
  return `${info.title}. ${info.detail}`
}
