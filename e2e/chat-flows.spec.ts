import { expect, test } from '@playwright/test'
import type { Page, Route } from '@playwright/test'

const MODEL = 'e2e/model:free'
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': '*',
}

type ChatBody = Record<string, unknown> & { messages?: unknown[] }

function sse(text: string) {
  const chunk = (delta: object, finish: string | null, extra = {}) =>
    `data: ${JSON.stringify({
      id: 'gen-e2e',
      object: 'chat.completion.chunk',
      created: 1,
      model: MODEL,
      choices: [{ index: 0, delta, finish_reason: finish }],
      ...extra,
    })}\n\n`
  return (
    chunk({ role: 'assistant', content: text }, null) +
    chunk({}, 'stop', {
      usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
    }) +
    'data: [DONE]\n\n'
  )
}

/** Mocks OpenRouter; records chat-completion bodies and picks a reply per request kind. */
async function mockOpenRouter(page: Page) {
  const requests: ChatBody[] = []
  await page.route('https://openrouter.ai/api/v1/**', async (route: Route) => {
    const req = route.request()
    if (req.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: CORS })
    }
    const url = req.url()
    if (url.includes('/models')) {
      return route.fulfill({
        status: 200,
        headers: { ...CORS, 'content-type': 'application/json' },
        body: JSON.stringify({
          data: [
            {
              id: MODEL,
              name: 'E2E Model',
              context_length: 1000,
              pricing: { prompt: '0', completion: '0' },
              architecture: {
                input_modalities: ['text'],
                output_modalities: ['text'],
              },
              supported_parameters: ['temperature', 'max_tokens', 'tools'],
            },
          ],
        }),
      })
    }
    if (url.includes('/chat/completions')) {
      const body = JSON.parse(req.postData() ?? '{}') as ChatBody
      requests.push(body)
      const raw = JSON.stringify(body)
      const reply = raw.includes('You suggest follow-up questions')
        ? '["Why is that?","How does it scale?","Any caveats?"]'
        : raw.includes('You compress conversations')
          ? '- E2E summary bullet'
          : 'Mocked streamed reply'
      return route.fulfill({
        status: 200,
        headers: { ...CORS, 'content-type': 'text/event-stream' },
        body: sse(reply),
      })
    }
    return route.fulfill({ status: 404, headers: CORS, body: '{}' })
  })
  return requests
}

const isFollowUp = (b: ChatBody) =>
  JSON.stringify(b).includes('You suggest follow-up questions')
const isCompact = (b: ChatBody) =>
  JSON.stringify(b).includes('You compress conversations')

function seedState(longChat = false) {
  const now = Date.now()
  const long = 'lorem ipsum dolor sit amet '.repeat(26) // ~700 chars
  const messages = longChat
    ? Array.from({ length: 8 }, (_, i) => ({
        id: `m${i}`,
        role: i % 2 === 0 ? 'user' : 'assistant',
        parts: [{ type: 'text', content: `msg${i} ${long}` }],
        createdAt: new Date(now - (10 - i) * 60_000).toISOString(),
      }))
    : []
  return {
    conversationOrder: ['c1'],
    conversationsById: {
      c1: { id: 'c1', title: 'E2E chat', updatedAt: now, skillIds: [] },
    },
    messagesByConversationId: { c1: messages },
    currentConversationId: 'c1',
    selectedModel: MODEL,
    skills: [],
    enabledToolIds: [],
  }
}

async function open(page: Page, state: unknown) {
  const requests = await mockOpenRouter(page)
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
  return requests
}

async function send(page: Page, text: string) {
  await page.getByPlaceholder('Message…').fill(text)
  await page.getByRole('button', { name: 'Send', exact: true }).click()
}

async function setFollowUps(page: Page, on: boolean) {
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Chat settings' })
  await dialog.getByLabel('Suggest follow-up questions').setChecked(on)
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(dialog).toBeHidden()
}

test('normal send renders the streamed reply', async ({ page }) => {
  const requests = await open(page, seedState())
  await send(page, 'hello there')
  await expect(page.getByText('Mocked streamed reply')).toBeVisible({
    timeout: 20_000,
  })
  expect(requests).toHaveLength(1)
  expect(requests[0].model).toBe(MODEL)
  expect(requests[0].stream).toBe(true)
})

test('per-chat max tokens and temperature reach the request body', async ({
  page,
}) => {
  const requests = await open(page, seedState())
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Chat settings' })
  await dialog.getByLabel('Max tokens').fill('321')
  await dialog.getByLabel('Max tokens').blur()
  await dialog.getByLabel('Temperature').fill('0.3')
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await send(page, 'hi')
  await expect(page.getByText('Mocked streamed reply')).toBeVisible({
    timeout: 20_000,
  })
  expect(requests).toHaveLength(1)
  expect(requests[0].temperature).toBe(0.3)
  const limit = requests[0].max_completion_tokens ?? requests[0].max_tokens
  expect(limit).toBe(321)
})

test('a failed compact shows a short, friendly error', async ({ page }) => {
  await open(page, seedState(true))
  await expect(page.getByText(/^msg0 /)).toBeVisible()
  // Registered last, so it wins over the default mock.
  await page.route('**/chat/completions', (route) =>
    route.fulfill({
      status: 429,
      headers: {
        ...CORS,
        'content-type': 'application/json',
        'access-control-expose-headers': 'retry-after',
        'retry-after': '120',
      },
      body: JSON.stringify({
        error: {
          message:
            'You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/g.',
          code: 429,
        },
      }),
    }),
  )
  await page.getByRole('button', { name: 'Compact chat' }).click()
  const alert = page.getByRole('alert').filter({ hasText: 'Compact failed' })
  await expect(alert).toBeVisible({ timeout: 20_000 })
  await expect(alert).not.toContainText('aistudio')
  await expect(alert).not.toContainText('googleapis')
  if (process.env.EVIDENCE_DIR) {
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/chat-07-compact-friendly-error.png`,
    })
  }
  // The chat is untouched and can be compacted again.
  await expect(page.getByText(/^msg0 /)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Compact chat' })).toBeEnabled()
})

test('a chat too big for a free model says so instead of "wait and retry"', async ({
  page,
}) => {
  await open(page, seedState(true))
  await expect(page.getByText(/^msg0 /)).toBeVisible()
  let calls = 0
  // The refusal OpenRouter really sent for a 230k-token compact on Gemma.
  await page.route('**/chat/completions', (route) => {
    calls++
    return route.fulfill({
      status: 429,
      headers: { ...CORS, 'content-type': 'application/json' },
      body: JSON.stringify({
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
    })
  })
  await page.getByRole('button', { name: 'Compact chat' }).click()
  const alert = page.getByRole('alert').filter({ hasText: 'Compact failed' })
  await expect(alert).toContainText('Too much text for this model', {
    timeout: 20_000,
  })
  await expect(alert).toContainText('waiting will not help')
  await expect(alert).not.toContainText('googleapis')
  // Asked once: waiting cannot fix this, so it is not retried.
  expect(calls).toBe(1)
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/chat-13-too-much-text-for-model.png`,
    })
})

test('a rate-limited compact says why it is waiting, then finishes', async ({
  page,
}) => {
  await open(page, seedState(true))
  await expect(page.getByText(/^msg0 /)).toBeVisible()
  let refused = false
  await page.route('**/chat/completions', (route) => {
    if (refused) return route.fallback()
    refused = true
    return route.fulfill({
      status: 429,
      headers: {
        ...CORS,
        'content-type': 'application/json',
        'access-control-expose-headers': 'retry-after',
        'retry-after': '3',
      },
      body: JSON.stringify({ error: { message: 'Rate limited', code: 429 } }),
    })
  })
  await page.getByRole('button', { name: 'Compact chat' }).click()
  const meter = page.getByTestId('context-meter')
  await expect(meter.getByRole('status')).toContainText('Rate limited')
  if (process.env.EVIDENCE_DIR) {
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/chat-11-compact-waiting-note.png`,
    })
  }
  await expect(page.getByText('E2E summary bullet')).toBeVisible({
    timeout: 20_000,
  })
  await expect(meter.getByRole('status')).toHaveCount(0)
})

test('compact chat summarizes, replaces messages, and undo restores', async ({
  page,
}) => {
  const requests = await open(page, seedState(true))
  await expect(page.getByText(/^msg0 /)).toBeVisible()
  await page.getByRole('button', { name: 'Compact chat' }).click()
  await expect(page.getByText('E2E summary bullet')).toBeVisible({
    timeout: 20_000,
  })
  expect(requests.filter(isCompact)).toHaveLength(1)
  await expect(page.getByText(/^msg0 /)).toHaveCount(0)
  await expect(page.getByText(/^msg7 /)).toBeVisible()
  await page.getByRole('button', { name: 'Undo compact' }).click()
  await expect(page.getByText(/^msg0 /)).toBeVisible()
  await expect(page.getByText('E2E summary bullet')).toHaveCount(0)
})

test('follow-up suggestions: ON issues the extra request, OFF does not', async ({
  page,
}) => {
  const requests = await open(page, seedState())
  await send(page, 'first')
  await expect(page.getByText('Mocked streamed reply')).toBeVisible({
    timeout: 20_000,
  })
  await page.waitForTimeout(500)
  expect(requests.filter(isFollowUp)).toHaveLength(0)
  await expect(page.getByLabel('Suggested follow-up questions')).toHaveCount(0)

  await setFollowUps(page, true)
  await send(page, 'second')
  const chips = page.getByLabel('Suggested follow-up questions')
  await expect(chips.getByRole('button', { name: 'Why is that?' })).toBeVisible(
    { timeout: 20_000 },
  )
  await expect(chips.getByRole('button')).toHaveCount(3)
  expect(requests.filter(isFollowUp)).toHaveLength(1)
})

test('skills export downloads JSON and re-import merges without duplicates', async ({
  page,
}) => {
  await open(page, seedState())
  await page.keyboard.press('ControlOrMeta+k')
  await page
    .getByRole('dialog', { name: 'Command palette' })
    .getByRole('combobox')
    .fill('skills')
  await page.getByRole('option', { name: /Open skills/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Skills' })
  await dialog.getByRole('button', { name: 'Add built-in skill: ELI5' }).click()
  await expect(dialog.getByText('ELI5', { exact: true })).toBeVisible()

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('button', { name: 'Export skills' }).click(),
  ])
  expect(download.suggestedFilename()).toBe('solid-free-chat-skills.json')
  const path = await download.path()
  const json = JSON.parse(
    (await import('node:fs')).readFileSync(path, 'utf8'),
  ) as { skills: Array<{ name: string }> }
  expect(json.skills.map((s) => s.name)).toEqual(['ELI5'])

  await dialog.getByLabel('Import skills file').setInputFiles(path)
  await expect(dialog.getByRole('status')).toContainText('0 added, 0 updated')
  await expect(dialog.getByText('ELI5', { exact: true })).toHaveCount(1)
})

test('calculate tool call round-trips through the agent loop', async ({
  page,
}) => {
  const requests = await open(page, {
    ...seedState(),
    enabledToolIds: ['calculate'],
  })
  // Registered after open(), so it takes precedence over the default mock.
  await page.route(
    'https://openrouter.ai/api/v1/chat/completions',
    async (route: Route) => {
      const body = JSON.parse(route.request().postData() ?? '{}') as ChatBody
      requests.push(body)
      const chunk = (delta: object, finish: string | null) =>
        `data: ${JSON.stringify({
          id: 'gen-e2e',
          object: 'chat.completion.chunk',
          created: 1,
          model: MODEL,
          choices: [{ index: 0, delta, finish_reason: finish }],
        })}\n\n`
      const hasToolResult = JSON.stringify(body.messages).includes(
        '"role":"tool"',
      )
      const payload = hasToolResult
        ? sse('The answer is 56.')
        : chunk(
            {
              role: 'assistant',
              tool_calls: [
                {
                  index: 0,
                  id: 'call_1',
                  type: 'function',
                  function: {
                    name: 'calculate',
                    arguments: '{"expression":"7 * 8"}',
                  },
                },
              ],
            },
            null,
          ) +
          chunk({}, 'tool_calls') +
          'data: [DONE]\n\n'
      return route.fulfill({
        status: 200,
        headers: { ...CORS, 'content-type': 'text/event-stream' },
        body: payload,
      })
    },
  )
  await send(page, 'What is 7 times 8?')
  await expect(page.getByText('The answer is 56.').first()).toBeVisible()
  const followUp = requests.find((b) =>
    JSON.stringify(b.messages).includes('"role":"tool"'),
  )
  expect(JSON.stringify(followUp?.messages)).toContain('56')
})

test('empty final turn after a tool result triggers one nudge', async ({
  page,
}) => {
  const requests = await open(page, {
    ...seedState(),
    enabledToolIds: ['calculate'],
  })
  await page.route(
    'https://openrouter.ai/api/v1/chat/completions',
    async (route: Route) => {
      const body = JSON.parse(route.request().postData() ?? '{}') as ChatBody
      requests.push(body)
      const raw = JSON.stringify(body.messages)
      const chunk = (delta: object, finish: string | null) =>
        `data: ${JSON.stringify({
          id: 'gen-e2e',
          object: 'chat.completion.chunk',
          created: 1,
          model: MODEL,
          choices: [{ index: 0, delta, finish_reason: finish }],
        })}\n\n`
      const nudged = raw.includes('Please give your final answer')
      const hasToolResult = raw.includes('"role":"tool"')
      const payload = nudged
        ? sse('The answer is 56.')
        : hasToolResult
          ? chunk({ role: 'assistant', content: '' }, 'stop') +
            'data: [DONE]\n\n'
          : chunk(
              {
                role: 'assistant',
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_1',
                    type: 'function',
                    function: {
                      name: 'calculate',
                      arguments: '{"expression":"7 * 8"}',
                    },
                  },
                ],
              },
              null,
            ) +
            chunk({}, 'tool_calls') +
            'data: [DONE]\n\n'
      return route.fulfill({
        status: 200,
        headers: { ...CORS, 'content-type': 'text/event-stream' },
        body: payload,
      })
    },
  )
  await send(page, 'What is 7 times 8?')
  await expect(page.getByText('The answer is 56.').first()).toBeVisible()
  await expect(page.getByTestId('nudge-notice')).toBeVisible()
  expect(
    requests.filter((b) =>
      JSON.stringify(b.messages).includes('Please give your final answer'),
    ),
  ).toHaveLength(1)
})

test('bookmarking a message lists it on the Saved page', async ({ page }) => {
  await open(page, seedState(true))
  await page.getByRole('button', { name: 'Bookmark message' }).first().click()
  await expect(
    page.getByRole('button', { name: 'Remove bookmark' }),
  ).toHaveCount(1)
  await page.getByRole('link', { name: 'Saved', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'Saved messages' }),
  ).toBeVisible()
  const cards = page.getByTestId('saved-message')
  await expect(cards).toHaveCount(1)
  await expect(cards.first()).toContainText('E2E chat')
  await page.reload()
  await expect(page.getByTestId('saved-message')).toHaveCount(1)
})

test('regenerate keeps the previous reply as a switchable variant', async ({
  page,
}) => {
  await open(page, seedState())
  await send(page, 'hi')
  await expect(page.getByText('Mocked streamed reply')).toBeVisible({
    timeout: 20_000,
  })
  await page.getByRole('button', { name: 'Regenerate this response' }).click()
  const pos = page.getByTestId('variant-position')
  await expect(pos).toHaveText('2/2', { timeout: 20_000 })
  await page.getByRole('button', { name: 'Previous version' }).click()
  await expect(pos).toHaveText('1/2')
})

test('display font size applies to messages and persists', async ({ page }) => {
  await open(page, seedState(true))
  const bubble = page.locator('.chat-bubble').first()
  await expect(bubble).toHaveCSS('font-size', '14px')
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Chat settings' })
  await dialog.getByLabel('Font size').selectOption('xl')
  await expect(page.locator('html')).toHaveAttribute('data-font', 'xl')
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(bubble).toHaveCSS('font-size', '19px')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-font', 'xl')
  await expect(page.locator('.chat-bubble').first()).toHaveCSS(
    'font-size',
    '19px',
  )
})

test('a reply that breaks off with "busy" is asked for again by itself', async ({
  page,
}) => {
  await open(page, seedState())
  await setFollowUps(page, false)
  // The shape OpenRouter documents for an error part-way through a stream.
  const part = (extra: object) =>
    `data: ${JSON.stringify({
      id: 'gen-e2e',
      object: 'chat.completion.chunk',
      created: 1,
      model: MODEL,
      ...extra,
    })}\n\n`
  const brokenOff =
    part({
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', content: 'Half an ans' },
          finish_reason: null,
        },
      ],
    }) +
    part({
      error: { code: 503, message: 'The model is overloaded. Try later.' },
      choices: [{ index: 0, delta: { content: '' }, finish_reason: 'error' }],
    }) +
    'data: [DONE]\n\n'
  let chats = 0
  await page.route('**/chat/completions', (route) => {
    if (route.request().method() !== 'POST' || ++chats > 1)
      return route.fallback()
    return route.fulfill({
      status: 200,
      headers: { ...CORS, 'content-type': 'text/event-stream' },
      body: brokenOff,
    })
  })
  await send(page, 'hi')
  const alert = page.getByRole('alert')
  await expect(alert).toContainText('Model is busy', { timeout: 20_000 })
  await expect(page.getByTestId('chat-auto-retry')).toContainText(
    /Asking again in \ds/,
  )
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/chat-12-broken-reply-asking-again.png`,
    })
  await expect(page.getByText('Mocked streamed reply')).toBeVisible({
    timeout: 20_000,
  })
  await expect(alert).toHaveCount(0)
  await expect(page.getByText('Half an ans')).toHaveCount(0)
  // One question, one answer: the broken reply was replaced, not kept beside it.
  await expect(page.locator('.chat-bubble')).toHaveCount(2)
  expect(chats).toBe(2)
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/chat-12-broken-reply-recovered.png`,
    })
})

test('a reply that keeps breaking off is retried once, then left with Retry', async ({
  page,
}) => {
  await open(page, seedState())
  await setFollowUps(page, false)
  let chats = 0
  await page.route('**/chat/completions', (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    chats++
    return route.fulfill({
      status: 200,
      headers: { ...CORS, 'content-type': 'text/event-stream' },
      body:
        `data: ${JSON.stringify({
          id: 'gen-e2e',
          object: 'chat.completion.chunk',
          created: 1,
          model: MODEL,
          choices: [
            {
              index: 0,
              delta: { role: 'assistant', content: 'Half an ans' },
              finish_reason: null,
            },
          ],
        })}\n\n` +
        `data: ${JSON.stringify({
          id: 'gen-e2e',
          object: 'chat.completion.chunk',
          created: 1,
          model: MODEL,
          error: { code: 503, message: 'The model is overloaded.' },
          choices: [
            { index: 0, delta: { content: '' }, finish_reason: 'error' },
          ],
        })}\n\n` +
        'data: [DONE]\n\n',
    })
  })
  await send(page, 'hi')
  const alert = page.getByRole('alert')
  await expect(page.getByTestId('chat-auto-retry')).toBeVisible({
    timeout: 20_000,
  })
  await expect.poll(() => chats, { timeout: 20_000 }).toBe(2)
  await expect(alert.getByRole('button', { name: 'Retry' })).toBeEnabled({
    timeout: 20_000,
  })
  await expect(page.getByTestId('chat-auto-retry')).toHaveCount(0)
  await page.waitForTimeout(7_000)
  expect(chats).toBe(2)
})

test('a busy model offers the free router, which answers the same message', async ({
  page,
}) => {
  await open(page, seedState())
  await setFollowUps(page, false)
  const BACKUP = 'openrouter/free'
  const asked: string[] = []
  await page.route('**/chat/completions', (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    const model = String(
      (JSON.parse(route.request().postData() ?? '{}') as ChatBody).model,
    )
    asked.push(model)
    const chunk = (extra: object) =>
      `data: ${JSON.stringify({
        id: 'gen-e2e',
        object: 'chat.completion.chunk',
        created: 1,
        model,
        ...extra,
      })}\n\n`
    return route.fulfill({
      status: 200,
      headers: { ...CORS, 'content-type': 'text/event-stream' },
      body:
        model === BACKUP
          ? sse('Answer from another model')
          : chunk({
              choices: [
                {
                  index: 0,
                  delta: { role: 'assistant', content: 'Half an ans' },
                  finish_reason: null,
                },
              ],
            }) +
            chunk({
              error: { code: 503, message: 'The model is overloaded.' },
              choices: [
                { index: 0, delta: { content: '' }, finish_reason: 'error' },
              ],
            }) +
            'data: [DONE]\n\n',
    })
  })
  await send(page, 'hi')
  const other = page.getByTestId('chat-try-other-model')
  await expect(other).toHaveText('Try Free Models Router', { timeout: 20_000 })
  // The app first asks the same model once more by itself.
  await expect.poll(() => asked.length, { timeout: 20_000 }).toBe(2)
  await expect(other).toBeEnabled({ timeout: 20_000 })
  await expect(page.getByTestId('chat-auto-retry')).toHaveCount(0)
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/chat-14-busy-offers-other-model.png`,
    })
  await other.click()
  await expect(page.getByText('Answer from another model').first()).toBeVisible(
    { timeout: 20_000 },
  )
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(asked.at(-1)).toBe(BACKUP)
  await expect(page.getByRole('log', { name: 'Conversation' })).toContainText(
    'hi',
  )
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/chat-14-other-model-answered.png`,
    })
})
