import type { AnyTextAdapter, StreamChunk, Tool } from '@tanstack/ai'
import { chat, maxIterations } from '@tanstack/ai'
import {
  createOpenRouterResponsesText,
  createOpenRouterText,
} from '@tanstack/ai-openrouter'
import { createOpenaiChatCompletions } from '@tanstack/ai-openai'
import {
  OPENROUTER_API_BASE_URL,
  OPENROUTER_APP_TITLE,
} from '../openrouter-api'
import { getProvider } from '../providers'
import { describeFailure, requestPool } from './request-pool'
import type { FailureInfo, WaitInfo } from './request-pool'

/** Upper bound on model ↔ tool round trips per user turn. */
export const MAX_AGENT_ITERATIONS = 12

export type RunAgentOptions = {
  providerId?: string
  apiKey: string
  model: string
  messages: unknown[]
  systemPrompt?: string
  /** Undefined = provider default. */
  temperature?: number
  maxTokens?: number
  /** Provider-specific request fields (e.g. reasoning effort), sent as-is. */
  extraModelOptions?: Record<string, unknown>
  tools?: Tool[]
  abortSignal?: AbortSignal
  /**
   * The request is waiting: queued behind others, or backing off after the
   * model said it was rate limited or busy. Show it so nothing looks stuck.
   */
  onWait?: (info: WaitInfo) => void
  /** The request is running again after a wait. */
  onResume?: () => void
}

/** Chat Completions adapter rejects inline document data; Responses supports it. */
function messagesIncludeDocumentParts(messages: unknown[]): boolean {
  for (const message of messages) {
    if (!message || typeof message !== 'object') continue
    for (const key of ['parts', 'content'] as const) {
      const list = (message as Record<string, unknown>)[key]
      if (
        Array.isArray(list) &&
        list.some(
          (p) =>
            p &&
            typeof p === 'object' &&
            (p as { type?: string }).type === 'document',
        )
      ) {
        return true
      }
    }
  }
  return false
}

/** Providers' CORS preflights reject the OpenAI SDK's `x-stainless-*` headers. */
function withoutStainlessHeaders(init?: RequestInit): RequestInit {
  const headers = new Headers(init?.headers)
  for (const name of [...headers.keys()]) {
    if (name.startsWith('x-stainless-')) headers.delete(name)
  }
  return { ...init, headers }
}

/**
 * Runs the full agent loop in the browser: model calls go straight to
 * OpenRouter (the key never touches this app's server), and tools execute
 * locally.
 */
export async function* runAgent(
  options: RunAgentOptions,
): AsyncGenerator<StreamChunk> {
  const provider = getProvider(options.providerId)

  const abortController = new AbortController()
  const onAbort = () => abortController.abort()
  if (options.abortSignal?.aborted) abortController.abort()
  else options.abortSignal?.addEventListener('abort', onAbort, { once: true })

  // Every HTTP call goes through the shared pool: it queues, spaces out and
  // retries requests so parallel chats do not knock each other over.
  let failure: FailureInfo | undefined
  const pooledFetch = (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    failure = undefined
    return requestPool.fetch(input, init, {
      provider: provider.id,
      model: options.model,
      signal: abortController.signal,
      onWait: options.onWait,
      onResume: options.onResume,
      onFailure: (info) => {
        failure = info
      },
    })
  }

  const adapterConfig = {
    serverURL: OPENROUTER_API_BASE_URL,
    httpReferer: location.origin,
    appTitle: OPENROUTER_APP_TITLE,
    // The SDK only ever calls `.request()` on its HTTP client.
    httpClient: { request: (req: Request) => pooledFetch(req) } as never,
    // The pool retries (briefly, and visibly). The SDK's own default would
    // silently retry a busy model for up to an hour.
    retryConfig: { strategy: 'none' as const },
  }
  const adapter =
    provider.id !== 'openrouter'
      ? createOpenaiChatCompletions(options.model as never, options.apiKey, {
          baseURL: provider.baseUrl,
          dangerouslyAllowBrowser: true,
          maxRetries: 0,
          fetch: (input, init) =>
            pooledFetch(input, withoutStainlessHeaders(init)),
        })
      : messagesIncludeDocumentParts(options.messages)
        ? createOpenRouterResponsesText(
            options.model as never,
            options.apiKey,
            adapterConfig,
          )
        : createOpenRouterText(
            options.model as never,
            options.apiKey,
            adapterConfig,
          )

  const systemPrompt = options.systemPrompt?.trim() ?? ''
  const tools = options.tools ?? []
  // Each adapter spells the limit differently (request body shape).
  const { temperature, maxTokens } = options
  const usesResponses =
    provider.id === 'openrouter' &&
    messagesIncludeDocumentParts(options.messages)
  const maxKey =
    provider.id !== 'openrouter'
      ? 'max_tokens'
      : usesResponses
        ? 'maxOutputTokens'
        : 'maxCompletionTokens'
  const modelOptions = {
    ...(temperature !== undefined ? { temperature } : {}),
    ...(maxTokens !== undefined ? { [maxKey]: maxTokens } : {}),
    ...options.extraModelOptions,
  }
  // TanStack AI strips role=system UIMessages during conversion; the OpenRouter
  // adapter injects via systemPrompts (see mapTextOptionsToSDK).
  const stream = chat({
    adapter: adapter as unknown as AnyTextAdapter,
    messages: options.messages as never,
    ...(systemPrompt.length > 0 ? { systemPrompts: [systemPrompt] } : {}),
    ...(Object.keys(modelOptions).length > 0 ? { modelOptions } : {}),
    ...(tools.length > 0
      ? { tools, agentLoopStrategy: maxIterations(MAX_AGENT_ITERATIONS) }
      : {}),
    abortController,
    // A stream cut short by Stop is not an error worth a console line.
    debug: {
      provider: false,
      output: false,
      middleware: false,
      tools: false,
      agentLoop: false,
      config: false,
      request: false,
      sandbox: false,
      errors: true,
      logger: {
        debug: () => {},
        info: () => {},
        warn: (message, meta) => console.warn(message, meta),
        error: (message, meta) => {
          if (!abortController.signal.aborted) console.error(message, meta)
        },
      },
    },
  })
  try {
    for await (const chunk of stream) {
      if (
        chunk.type === 'RUN_ERROR' &&
        failure &&
        !abortController.signal.aborted
      ) {
        // Providers often answer just "Provider returned error"; say what
        // actually happened so the UI can show "rate limited" or "busy".
        const message = describeFailure(failure)
        yield { ...chunk, message, error: { ...chunk.error, message } }
        continue
      }
      yield chunk
    }
  } finally {
    options.abortSignal?.removeEventListener('abort', onAbort)
  }
}
