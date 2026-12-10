import { expect } from '@playwright/test'
import type { Page } from '@playwright/test'

/** Screenshots land under test-results (gitignored), never an absolute machine path. */
export const QA_SHOTS = 'test-results/shots/qa4'

type Conv = { id: string; title: string; tags?: string[]; pinned?: boolean }

/** Seeds local storage with chats; c1 holds a short user/assistant exchange. */
export function seedChats(convs: Conv[], assistantElapsedMs?: number) {
  const now = Date.now()
  const conversationsById: Record<string, unknown> = {}
  const messagesByConversationId: Record<string, unknown[]> = {}
  convs.forEach((c, i) => {
    conversationsById[c.id] = {
      ...c,
      updatedAt: now - i * 3_600_000,
      skillIds: [],
    }
    messagesByConversationId[c.id] = [
      {
        id: `${c.id}-u`,
        role: 'user',
        parts: [{ type: 'text', content: 'hello there' }],
        createdAt: new Date(now - 60_000).toISOString(),
      },
      {
        id: `${c.id}-a`,
        role: 'assistant',
        parts: [
          {
            type: 'text',
            content:
              'The quick brown fox jumps over the lazy dog.\n\n```js\nconst a = 1\n```',
          },
        ],
        createdAt: new Date(now - 30_000).toISOString(),
        tokenUsage: {
          promptTokens: 10,
          completionTokens: 50,
          totalTokens: 60,
          recordedAt: now,
        },
        ...(assistantElapsedMs ? { elapsedMs: assistantElapsedMs } : {}),
      },
    ]
  })
  return {
    conversationOrder: convs.map((c) => c.id),
    conversationsById,
    messagesByConversationId,
    currentConversationId: convs[0].id,
    selectedModel: 'openrouter/free',
    skills: [],
    enabledToolIds: [],
  }
}

export async function openSeeded(page: Page, state: unknown) {
  await page.addInitScript((s) => {
    if (window !== window.top) return
    if (sessionStorage.getItem('e2e-seeded')) return
    sessionStorage.setItem('e2e-seeded', '1')
    sessionStorage.setItem(
      'solid-free-chat-openrouter-api-key',
      'sk-or-e2e-fake',
    )
    localStorage.setItem('tour-seen-v1', '1')
    localStorage.setItem('solid-free-chat:v2', JSON.stringify(s))
  }, state)
  await page.goto('/')
  await expect(page.getByRole('log', { name: 'Conversation' })).toBeVisible({
    timeout: 20_000,
  })
}

export const QA7_SHOTS = QA_SHOTS.replace('qa4', 'qa7')

/** Seed with a long multi-turn chat where replies contain headings. */
export function seedOutlineChat() {
  const state = seedChats([{ id: 'c1', title: 'Outline' }])
  const msgs: unknown[] = []
  const filler = Array.from(
    { length: 12 },
    () => 'Lorem ipsum dolor sit amet.',
  ).join('\n\n')
  for (let i = 1; i <= 6; i++) {
    msgs.push({
      id: `u${i}`,
      role: 'user',
      parts: [
        { type: 'text', content: `Question number ${i} about topic ${i}` },
      ],
      createdAt: new Date(Date.now() - (20 - i) * 60_000).toISOString(),
    })
    msgs.push({
      id: `a${i}`,
      role: 'assistant',
      parts: [
        {
          type: 'text',
          content: `# Answer ${i}\n\n${filler}\n\n## Details ${i}\n\n${filler}\n\n\`\`\`sh\n# not a heading ${i}\n\`\`\``,
        },
      ],
      createdAt: new Date(Date.now() - (20 - i) * 60_000 + 1000).toISOString(),
    })
  }
  ;(state.messagesByConversationId as Record<string, unknown[]>).c1 = msgs
  return state
}

const MODEL_API_CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': '*',
  'access-control-expose-headers': 'retry-after',
}

export const E2E_MODEL = 'e2e/model:free'

/** A complete streamed chat-completions reply holding `text`. */
export function sseReply(text: string, model = E2E_MODEL): string {
  const chunk = (delta: object, finish: string | null) =>
    `data: ${JSON.stringify({
      id: 'gen-e2e',
      object: 'chat.completion.chunk',
      created: 1,
      model,
      choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`
  return (
    chunk({ role: 'assistant', content: text }, null) +
    chunk({}, 'stop') +
    'data: [DONE]\n\n'
  )
}

export type MockReply =
  string | { status: number; message?: string; retryAfter?: number }

/**
 * Fakes the OpenRouter API for a feature-page spec: a model list plus a reply
 * per request. `reply` gets the request number (1-based) and body, and returns
 * the text to stream or an HTTP error. Returns a counter of requests made.
 */
export async function mockModelApi(
  page: Page,
  reply: (n: number, body: { model?: string }) => MockReply,
  models: string[] = [E2E_MODEL],
) {
  const calls = { count: 0 }
  await page.route('https://openrouter.ai/api/v1/**', async (route) => {
    const req = route.request()
    if (req.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: MODEL_API_CORS })
    }
    if (req.url().includes('/models')) {
      return route.fulfill({
        status: 200,
        headers: { ...MODEL_API_CORS, 'content-type': 'application/json' },
        body: JSON.stringify({
          data: models.map((id) => ({
            id,
            name: id,
            context_length: 1000,
            pricing: { prompt: '0', completion: '0' },
            architecture: {
              input_modalities: ['text'],
              output_modalities: ['text'],
            },
            supported_parameters: ['temperature', 'max_tokens'],
          })),
        }),
      })
    }
    if (req.url().includes('/chat/completions')) {
      const body = (req.postDataJSON() ?? {}) as { model?: string }
      const r = reply(++calls.count, body)
      if (typeof r === 'string') {
        return route.fulfill({
          status: 200,
          headers: { ...MODEL_API_CORS, 'content-type': 'text/event-stream' },
          body: sseReply(r, body.model),
        })
      }
      return route.fulfill({
        status: r.status,
        headers: {
          ...MODEL_API_CORS,
          'content-type': 'application/json',
          ...(r.retryAfter ? { 'retry-after': String(r.retryAfter) } : {}),
        },
        body: JSON.stringify({
          error: {
            message: r.message ?? 'Provider returned error',
            code: r.status,
          },
        }),
      })
    }
    return route.fulfill({ status: 404, headers: MODEL_API_CORS, body: '{}' })
  })
  return calls
}

/** Opens a feature page with a fake key saved (or none) and the tour hidden. */
export async function openFeaturePage(
  page: Page,
  path: string,
  options: { key?: boolean } = {},
) {
  await page.addInitScript((withKey) => {
    if (window !== window.top) return
    if (sessionStorage.getItem('e2e-seeded')) return
    sessionStorage.setItem('e2e-seeded', '1')
    if (withKey) {
      sessionStorage.setItem(
        'solid-free-chat-openrouter-api-key',
        'sk-or-e2e-fake',
      )
    }
    localStorage.setItem('tour-seen-v1', '1')
  }, options.key ?? true)
  await page.goto(path)
  await waitForApp(page)
}

/** Resolves once the page is interactive, so typing is not lost to hydration. */
export async function waitForApp(page: Page) {
  await page.locator('html[data-ready="true"]').waitFor({ timeout: 30_000 })
}
