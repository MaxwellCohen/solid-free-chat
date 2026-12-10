import { expect, test } from '@playwright/test'
import type { Page, Route } from '@playwright/test'
import { openSeeded, seedChats } from './helpers'

const MODEL = 'e2e/model:free'
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': '*',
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

async function mockOpenRouter(
  page: Page,
  reply: (n: number) => { status?: number; body?: unknown; text?: string },
  models?: unknown[],
) {
  let n = 0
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
          data:
            models ??
            Array.from({ length: 12 }, (_, i) => ({
              id: i === 0 ? MODEL : `e2e/m${i}:free`,
              name: i === 3 ? 'Readable Model Name' : `Model ${i}`,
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
      n += 1
      const r = reply(n)
      if (r.status) {
        return route.fulfill({
          status: r.status,
          headers: { ...CORS, 'content-type': 'application/json' },
          body: JSON.stringify(r.body ?? { error: { message: 'error' } }),
        })
      }
      const text = r.text ?? 'Mocked reply'
      const chunk = (delta: object, finish: string | null) =>
        `data: ${JSON.stringify({
          id: 'gen-e2e',
          object: 'chat.completion.chunk',
          created: 1,
          model: MODEL,
          choices: [{ index: 0, delta, finish_reason: finish }],
        })}\n\n`
      return route.fulfill({
        status: 200,
        headers: { ...CORS, 'content-type': 'text/event-stream' },
        body:
          chunk({ role: 'assistant', content: text }, null) +
          chunk({}, 'stop') +
          'data: [DONE]\n\n',
      })
    }
    return route.fulfill({ status: 404, headers: CORS, body: '{}' })
  })
}

function seedEmptyAssistant() {
  const state = seedChats([{ id: 'c1', title: 'Alpha' }])
  ;(state.messagesByConversationId as Record<string, unknown[]>).c1 = [
    {
      id: 'c1-u',
      role: 'user',
      parts: [{ type: 'text', content: 'Hello there' }],
      createdAt: new Date().toISOString(),
    },
    {
      id: 'c1-a',
      role: 'assistant',
      parts: [],
      createdAt: new Date().toISOString(),
    },
  ]
  state.selectedModel = MODEL
  return state
}

test('empty assistant replies hide the bubble and actions', async ({
  page,
}) => {
  await mockOpenRouter(page, () => ({ status: 503, body: PROVIDER_503 }), [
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
  ])
  await openSeeded(page, seedEmptyAssistant())

  const thread = page.getByRole('log', { name: 'Conversation' })
  await expect(thread.getByText('Hello there')).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Regenerate this response' }),
  ).toHaveCount(0)
  await expect(page.locator('.chat-bubble')).toHaveCount(1) // user only

  await page.reload()
  await expect(page.getByRole('log', { name: 'Conversation' })).toBeVisible({
    timeout: 20_000,
  })
  await expect(
    page.getByRole('button', { name: 'Regenerate this response' }),
  ).toHaveCount(0)
  await expect(page.locator('.chat-bubble')).toHaveCount(1)
})

test('phone model toolbar keeps the selected model readable', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 780 })
  await mockOpenRouter(page, () => ({ text: 'ok' }))
  await openSeeded(page, {
    ...seedChats([{ id: 'c1', title: 'A' }]),
    selectedModel: 'e2e/m3:free',
  })

  const select = page.getByRole('combobox', { name: 'Model' })
  await expect(select).toBeVisible()
  const box = await select.boundingBox()
  expect(box).toBeTruthy()
  expect((box?.width ?? 0) >= 120).toBe(true)
  await expect(select).toHaveValue(/e2e\/m3:free/)
  // Filter stays available without crushing the select.
  await expect(
    page.getByRole('searchbox', { name: 'Filter Model' }),
  ).toBeVisible()
})

test('Warn above $ lives in Settings, not above the composer', async ({
  page,
}) => {
  await mockOpenRouter(page, () => ({ text: 'ok' }), [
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
  ])
  await openSeeded(page, {
    ...seedChats([{ id: 'c1', title: 'A' }], 1200),
    selectedModel: MODEL,
  })

  await expect(page.getByLabel('Warn above $')).toHaveCount(0)
  await page.getByRole('button', { name: /Chat settings/ }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  const warn = dialog.getByLabel('Warn above $')
  await expect(warn).toBeVisible()
  await warn.fill('1.25')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)

  await page.getByRole('button', { name: /Chat settings/ }).click()
  await expect(page.getByRole('dialog').getByLabel('Warn above $')).toHaveValue(
    '1.25',
  )
})

test('home sets Chat · Solid Free Chat title', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('log', { name: 'Conversation' })).toBeVisible({
    timeout: 20_000,
  })
  await expect(page).toHaveTitle('Chat · Solid Free Chat')
})

test('not-found page links back to main areas', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/this-page-does-not-exist')
  await expect(
    page.getByRole('heading', { name: 'Page not found' }),
  ).toBeVisible({ timeout: 20_000 })
  const nav = page.getByRole('navigation', { name: 'Main pages' })
  await expect(nav.getByRole('link', { name: 'Chat' })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'Arena' })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'Study' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Chat' }).first()).toBeVisible()
})

test('Connect a provider from Arena opens the key dialog on Chat', async ({
  page,
}) => {
  await page.addInitScript(() => {
    if (window !== window.top) return
    localStorage.setItem('tour-seen-v1', '1')
    sessionStorage.removeItem('solid-free-chat-openrouter-api-key')
    localStorage.removeItem('solid-free-chat-openrouter-api-key')
  })
  await page.goto('/arena')
  await expect(page.getByTestId('api-key-notice')).toBeVisible({
    timeout: 20_000,
  })
  await page.getByRole('link', { name: 'Connect a provider' }).click()
  await expect(page).toHaveURL(/\/$/)
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible({ timeout: 15_000 })
  await expect(dialog.getByRole('heading', { name: /API key/ })).toBeVisible()
  // Focus lands inside the dialog (title or first control).
  await expect
    .poll(async () =>
      dialog.evaluate((el) => el.contains(document.activeElement)),
    )
    .toBe(true)
})
