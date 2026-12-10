import { expect, test } from '@playwright/test'
import type { Page, Route } from '@playwright/test'
import { seedChats } from './helpers'

/**
 * The shared request pool: refusals that clear up on their own (429, 503) are
 * retried with a visible note, and ones that do not are explained plainly.
 */
const MODEL = 'e2e/model:free'
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': '*',
}

function sse(text: string) {
  const chunk = (delta: object, finish: string | null) =>
    `data: ${JSON.stringify({
      id: 'gen-e2e',
      object: 'chat.completion.chunk',
      created: 1,
      model: MODEL,
      choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`
  return (
    chunk({ role: 'assistant', content: text }, null) +
    chunk({}, 'stop') +
    'data: [DONE]\n\n'
  )
}

type Reply = { status?: number; body?: unknown; text?: string }

async function mockOpenRouter(page: Page, reply: (n: number) => Reply) {
  const times: number[] = []
  await page.route('https://openrouter.ai/api/v1/**', async (route: Route) => {
    const req = route.request()
    if (req.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: CORS })
    }
    if (req.url().includes('/models')) {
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
              supported_parameters: ['temperature', 'max_tokens'],
            },
          ],
        }),
      })
    }
    if (req.url().includes('/chat/completions')) {
      times.push(Date.now())
      const r = reply(times.length)
      if (r.status) {
        return route.fulfill({
          status: r.status,
          headers: { ...CORS, 'content-type': 'application/json' },
          body: JSON.stringify(r.body ?? { error: { message: 'error' } }),
        })
      }
      return route.fulfill({
        status: 200,
        headers: { ...CORS, 'content-type': 'text/event-stream' },
        body: sse(r.text ?? 'Mocked reply'),
      })
    }
    return route.fulfill({ status: 404, headers: CORS, body: '{}' })
  })
  return times
}

async function open(page: Page) {
  const state = {
    ...seedChats([{ id: 'c1', title: 'Alpha' }]),
    selectedModel: MODEL,
  }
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
  await expect(page.locator('[data-chat-composer]')).toBeVisible({
    timeout: 20_000,
  })
}

async function send(page: Page, text: string) {
  await page.locator('[data-chat-composer]').fill(text)
  await page.getByRole('button', { name: 'Send', exact: true }).click()
}

const PROVIDER_429 = {
  error: {
    message: 'Provider returned error',
    code: 429,
    metadata: { raw: 'Rate limit exceeded: free-models-per-min' },
  },
}
const PROVIDER_503 = {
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

test('a brief rate limit is waited out and the reply still arrives', async ({
  page,
}) => {
  const times = await mockOpenRouter(page, (n) =>
    n <= 2 ? { status: 429, body: PROVIDER_429 } : { text: 'Got through' },
  )
  await open(page)
  await send(page, 'hi')
  await expect(page.getByTestId('wait-notice')).toContainText(
    /Rate limited, retrying in \d+s/,
    { timeout: 20_000 },
  )
  await expect(page.getByText('Got through')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('wait-notice')).toHaveCount(0)
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(times).toHaveLength(3)
  // Backed off between tries instead of hammering.
  expect(times[1] - times[0]).toBeGreaterThan(1000)
  expect(times[2] - times[1]).toBeGreaterThan(times[1] - times[0])
})

test('a model that stays busy fails with a clear reason, not a hang', async ({
  page,
}) => {
  const times = await mockOpenRouter(page, () => ({
    status: 503,
    body: PROVIDER_503,
  }))
  await open(page)
  await send(page, 'hi')
  await expect(page.getByTestId('wait-notice')).toContainText(
    /Model busy, retrying in \d+s/,
    { timeout: 20_000 },
  )
  const alert = page.getByRole('alert')
  await expect(alert).toContainText('Model is busy', { timeout: 40_000 })
  await expect(alert.getByRole('button', { name: 'Retry' })).toBeEnabled()
  // A bounded number of tries, then it stops.
  expect(times).toHaveLength(4)
  await page.waitForTimeout(3000)
  expect(times).toHaveLength(4)
})

test('a daily limit is reported at once, with no pointless retries', async ({
  page,
}) => {
  const times = await mockOpenRouter(page, () => ({
    status: 429,
    body: {
      error: {
        message: 'Rate limit exceeded: free-models-per-day',
        code: 429,
      },
    },
  }))
  await open(page)
  await send(page, 'hi')
  await expect(page.getByRole('alert')).toContainText('Daily limit reached', {
    timeout: 20_000,
  })
  expect(times).toHaveLength(1)
})
