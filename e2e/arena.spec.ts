import { expect, test } from '@playwright/test'
import type { Route } from '@playwright/test'

const MODEL_A = 'e2e/arena-a:free'
const MODEL_B = 'e2e/arena-b:free'
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': '*',
}

function sse(text: string, model = MODEL_A) {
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

async function mockOpenRouter(page: import('@playwright/test').Page) {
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
              id: MODEL_A,
              name: 'Arena A',
              context_length: 1000,
              pricing: { prompt: '0', completion: '0' },
              architecture: {
                input_modalities: ['text'],
                output_modalities: ['text'],
              },
              supported_parameters: ['temperature', 'max_tokens'],
            },
            {
              id: MODEL_B,
              name: 'Arena B',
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
      const body = req.postDataJSON() as { model?: string }
      const model = body.model ?? MODEL_A
      return route.fulfill({
        status: 200,
        headers: { ...CORS, 'content-type': 'text/event-stream' },
        body: sse(`Answer from ${model}`, model),
      })
    }
    return route.fulfill({ status: 404, headers: CORS, body: '{}' })
  })
}

test('arena page renders, pickers work, no console errors', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  page.on('console', (m) => {
    if (m.type() !== 'error') return
    const t = m.text()
    if (/Failed to load resource|favicon|net::ERR/i.test(t)) return
    errors.push(`console: ${t}`)
  })
  await page.addInitScript(() => {
    sessionStorage.setItem(
      'solid-free-chat-openrouter-api-key',
      'sk-or-e2e-fake',
    )
    localStorage.setItem('tour-seen-v1', '1')
  })
  await page.goto('/arena')
  await expect(page.getByRole('heading', { name: 'Arena' })).toBeVisible({
    timeout: 20_000,
  })
  const p1 = page.getByLabel('Arena model 1')
  const p2 = page.getByLabel('Arena model 2')
  await expect(page.getByLabel('Arena model 3')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Compare' })).toBeDisabled()
  // Model list comes from the network; add options locally if it is blocked.
  await page.evaluate(() => {
    for (const label of ['Arena model 1', 'Arena model 2']) {
      const el = document.querySelector<HTMLSelectElement>(
        `select[aria-label="${label}"]`,
      )!
      if (el.options.length <= 1) {
        for (const id of ['x/a', 'x/b']) {
          const o = document.createElement('option')
          o.value = `openrouter\n${id}`
          o.textContent = id
          el.appendChild(o)
        }
      }
    }
  })
  await p1.selectOption({ index: 1 })
  await p2.selectOption({ index: 2 })
  await expect(p1).not.toHaveValue('')
  await expect(p2).not.toHaveValue('')
  await page.getByLabel('Arena prompt').fill('hello')
  await expect(page.getByRole('button', { name: 'Compare' })).toBeEnabled()
  await expect(page.getByRole('button', { name: 'Stop all' })).toBeDisabled()
  expect(errors).toEqual([])
})

test('arena shows API key notice without a key', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('tour-seen-v1', '1')
  })
  await page.goto('/arena')
  await expect(page.getByTestId('api-key-notice')).toBeVisible({
    timeout: 20_000,
  })
  await expect(page.getByTestId('api-key-notice')).toContainText(
    'compare models',
  )
  await expect(page.getByRole('button', { name: 'Compare' })).toBeDisabled()
  await expect(
    page.getByText(/Add an API key to compare/i).first(),
  ).toBeVisible()
})

test('arena explains why Compare is disabled and persists prompt', async ({
  page,
}) => {
  await page.addInitScript(() => {
    sessionStorage.setItem(
      'solid-free-chat-openrouter-api-key',
      'sk-or-e2e-fake',
    )
    localStorage.setItem('tour-seen-v1', '1')
  })
  await mockOpenRouter(page)
  await page.goto('/arena')
  await expect(page.getByRole('heading', { name: 'Arena' })).toBeVisible({
    timeout: 20_000,
  })
  await expect(page.getByText(/Enter a prompt to compare/i)).toBeVisible({
    timeout: 20_000,
  })
  await page.getByLabel('Arena prompt').fill('persist me')
  await page.getByLabel('Arena model 1').selectOption({ index: 1 })
  await page.getByLabel('Arena model 2').selectOption({ index: 2 })
  await expect(page.getByRole('button', { name: 'Compare' })).toBeEnabled()
  // Let the draft effect flush to localStorage before navigating away.
  await expect
    .poll(() =>
      page.evaluate(() =>
        localStorage.getItem('solid-free-chat:arena-draft-v1'),
      ),
    )
    .toContain('persist me')
  await page.goto('/about')
  await page.goto('/arena')
  await expect(page.getByLabel('Arena prompt')).toHaveValue('persist me', {
    timeout: 20_000,
  })
})

test('arena compare, copy, vote undo', async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem(
      'solid-free-chat-openrouter-api-key',
      'sk-or-e2e-fake',
    )
    localStorage.setItem('tour-seen-v1', '1')
  })
  await mockOpenRouter(page)

  await page.goto('/arena')
  await expect(page.getByLabel('Arena model 1')).not.toHaveValue('', {
    timeout: 20_000,
  })
  await page.getByLabel('Arena model 1').selectOption({ index: 1 })
  await page.getByLabel('Arena model 2').selectOption({ index: 2 })
  await page.getByLabel('Arena prompt').fill('hello arena')
  await page.getByRole('button', { name: 'Compare' }).click()
  await expect(page.getByText(/Answer from/).first()).toBeVisible({
    timeout: 20_000,
  })
  await expect(page.getByTestId('arena-status').first()).toHaveText('Done')

  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.getByRole('button', { name: 'Copy' }).first().click()
  await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible()

  await page.getByRole('button', { name: 'Vote best' }).first().click()
  await expect(page.getByText(/Voted for/i)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Undo vote' })).toBeVisible()
  await page.getByRole('button', { name: 'Undo vote' }).click()
  await expect(page.getByText(/Vote undone/i)).toBeVisible()

  // Reset asks in the page (not a browser box) and can be backed out of.
  const native: string[] = []
  page.on('dialog', (d) => {
    native.push(d.message())
    void d.dismiss()
  })
  await page.getByRole('button', { name: 'Vote best' }).first().click()
  const board = page.getByRole('region', { name: 'Leaderboard' })
  await expect(board).toBeVisible()
  const ask = page.getByRole('dialog', { name: 'Clear the leaderboard?' })
  await board.getByRole('button', { name: 'Reset' }).click()
  await expect(ask).toBeVisible()
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/arena-17-reset-dialog.png`,
    })
  await ask.getByRole('button', { name: 'Cancel' }).click()
  await expect(board).toBeVisible()
  await board.getByRole('button', { name: 'Reset' }).click()
  await ask.getByRole('button', { name: 'Clear', exact: true }).click()
  await expect(board).toHaveCount(0)
  expect(native).toEqual([])
})

test('an answer that breaks off with "busy" is asked for again from scratch', async ({
  page,
}) => {
  await page.addInitScript(() => {
    sessionStorage.setItem(
      'solid-free-chat-openrouter-api-key',
      'sk-or-e2e-fake',
    )
    localStorage.setItem('tour-seen-v1', '1')
  })
  await mockOpenRouter(page)
  // Registered last, so it wins: model A's first answer breaks off half way.
  let broke = false
  await page.route('**/chat/completions', (route) => {
    const body = route.request().postDataJSON() as { model?: string }
    if (broke || body.model !== MODEL_A) return route.fallback()
    broke = true
    const chunk = (extra: object) =>
      `data: ${JSON.stringify({
        id: 'gen-e2e',
        object: 'chat.completion.chunk',
        created: 1,
        model: MODEL_A,
        ...extra,
      })}\n\n`
    return route.fulfill({
      status: 200,
      headers: { ...CORS, 'content-type': 'text/event-stream' },
      body:
        chunk({
          choices: [
            {
              index: 0,
              delta: { role: 'assistant', content: 'HALF-ANSWER ' },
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

  await page.goto('/arena')
  await expect(page.getByLabel('Arena model 1')).not.toHaveValue('', {
    timeout: 20_000,
  })
  await page.getByLabel('Arena model 1').selectOption({ index: 1 })
  await page.getByLabel('Arena model 2').selectOption({ index: 2 })
  await page.getByLabel('Arena prompt').fill('hello arena')
  await page.getByRole('button', { name: 'Compare' }).click()
  await expect(page.getByText('Model busy, retrying in')).toBeVisible({
    timeout: 20_000,
  })
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/arena-18-broken-answer-retrying.png`,
    })
  await expect(page.getByText(`Answer from ${MODEL_A}`)).toBeVisible({
    timeout: 20_000,
  })
  await expect(page.getByText('HALF-ANSWER')).toHaveCount(0)
  await expect(page.getByTestId('arena-status').first()).toHaveText('Done')
  await expect(page.getByRole('alert')).toHaveCount(0)
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/arena-18-broken-answer-recovered.png`,
    })
})

test('arena shows friendly rate-limit error with Retry', async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem(
      'solid-free-chat-openrouter-api-key',
      'sk-or-e2e-fake',
    )
    localStorage.setItem('tour-seen-v1', '1')
  })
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
              id: MODEL_A,
              name: 'Arena A',
              context_length: 1000,
              pricing: { prompt: '0', completion: '0' },
              architecture: {
                input_modalities: ['text'],
                output_modalities: ['text'],
              },
              supported_parameters: ['temperature', 'max_tokens'],
            },
            {
              id: MODEL_B,
              name: 'Arena B',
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
      return route.fulfill({
        status: 429,
        headers: {
          ...CORS,
          'content-type': 'application/json',
          // Without this the browser hides Retry-After from page scripts.
          'access-control-expose-headers': 'retry-after',
          'retry-after': '120',
        },
        body: JSON.stringify({
          error: { message: 'Rate limit exceeded', code: 429 },
        }),
      })
    }
    return route.fulfill({ status: 404, headers: CORS, body: '{}' })
  })

  await page.goto('/arena')
  await expect(page.getByLabel('Arena model 1')).not.toHaveValue('', {
    timeout: 20_000,
  })
  await page.getByLabel('Arena model 1').selectOption({ index: 1 })
  await page.getByLabel('Arena model 2').selectOption({ index: 2 })
  await page.getByLabel('Arena prompt').fill('rate limit me')
  await page.getByRole('button', { name: 'Compare' }).click()
  await expect(
    page.getByText(/Too many requests|Rate limited/i).first(),
  ).toBeVisible({ timeout: 20_000 })
  await expect(
    page.getByRole('button', { name: 'Retry' }).first(),
  ).toBeVisible()
})

test('arena Ctrl+Enter runs compare', async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem(
      'solid-free-chat-openrouter-api-key',
      'sk-or-e2e-fake',
    )
    localStorage.setItem('tour-seen-v1', '1')
  })
  await mockOpenRouter(page)
  await page.goto('/arena')
  await expect(page.getByLabel('Arena model 1')).not.toHaveValue('', {
    timeout: 20_000,
  })
  await page.getByLabel('Arena model 1').selectOption({ index: 1 })
  await page.getByLabel('Arena model 2').selectOption({ index: 2 })
  const prompt = page.getByLabel('Arena prompt')
  await prompt.fill('shortcut run')
  await prompt.press('Control+Enter')
  await expect(page.getByText(/Answer from/).first()).toBeVisible({
    timeout: 20_000,
  })
})

test('a column whose model stays limited can hand its turn to the Free Models Router', async ({
  page,
}) => {
  await page.addInitScript(() => {
    sessionStorage.setItem(
      'solid-free-chat-openrouter-api-key',
      'sk-or-e2e-fake',
    )
    localStorage.setItem('tour-seen-v1', '1')
  })
  await mockOpenRouter(page)
  const asked: string[] = []
  await page.route('**/api/v1/chat/completions', (route) => {
    const req = route.request()
    if (req.method() !== 'POST') return route.fallback()
    const model = String((req.postDataJSON() as { model?: string }).model)
    asked.push(model)
    if (model === 'openrouter/free')
      return route.fulfill({
        status: 200,
        headers: { ...CORS, 'content-type': 'text/event-stream' },
        body: sse('Router answer here', model),
      })
    // "tokens per minute" is a hard limit: the request pool does not wait on it.
    return route.fulfill({
      status: 429,
      headers: { ...CORS, 'content-type': 'application/json' },
      body: JSON.stringify({
        error: { message: 'Input tokens per minute limit exceeded' },
      }),
    })
  })
  await page.goto('/arena')
  await expect(page.getByLabel('Arena model 1')).not.toHaveValue('', {
    timeout: 20_000,
  })
  await page
    .getByLabel('Arena model 1')
    .selectOption({ value: `openrouter\n${MODEL_A}` })
  await page
    .getByLabel('Arena model 2')
    .selectOption({ value: `openrouter\n${MODEL_B}` })
  await page.getByLabel('Arena prompt').fill('limit me')
  await page.getByRole('button', { name: 'Compare' }).click()
  const offers = page.getByTestId('arena-try-router')
  await expect(offers).toHaveCount(2, { timeout: 20_000 })
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/arena-19-limited-offers-router.png`,
    })
  await offers.first().click()
  const routerCol = page.getByRole('region', { name: /Free Models Router/ })
  await expect(routerCol).toContainText('Router answer here', {
    timeout: 20_000,
  })
  // The router is now one of the columns, so the other column offers Retry only.
  await expect(offers).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Retry' })).toHaveCount(1)
  expect(asked.at(-1)).toBe('openrouter/free')
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/arena-19-router-answered.png`,
    })
})

test('a column whose model answers with nothing offers Retry, not a blank Done', async ({
  page,
}) => {
  await page.addInitScript(() => {
    sessionStorage.setItem(
      'solid-free-chat-openrouter-api-key',
      'sk-or-e2e-fake',
    )
    localStorage.setItem('tour-seen-v1', '1')
  })
  await mockOpenRouter(page)
  let blank = true
  await page.route('**/api/v1/chat/completions', (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    const model = String(
      (route.request().postDataJSON() as { model?: string }).model,
    )
    if (model !== MODEL_A || !blank) return route.fallback()
    return route.fulfill({
      status: 200,
      headers: { ...CORS, 'content-type': 'text/event-stream' },
      body: sse('', model),
    })
  })
  await page.goto('/arena')
  await expect(page.getByLabel('Arena model 1')).not.toHaveValue('', {
    timeout: 20_000,
  })
  await page
    .getByLabel('Arena model 1')
    .selectOption({ value: `openrouter\n${MODEL_A}` })
  await page
    .getByLabel('Arena model 2')
    .selectOption({ value: `openrouter\n${MODEL_B}` })
  await page.getByLabel('Arena prompt').fill('hello arena')
  await page.getByRole('button', { name: 'Compare' }).click()
  await expect(page.getByText(`Answer from ${MODEL_B}`)).toBeVisible({
    timeout: 20_000,
  })
  await expect(page.getByRole('alert')).toContainText(
    'finished without answering',
  )
  const retry = page.getByRole('button', { name: 'Retry' })
  await expect(retry).toHaveCount(1)
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/arena-22-blank-answer-retry.png`,
    })
  blank = false
  await retry.click()
  await expect(page.getByText(`Answer from ${MODEL_A}`)).toBeVisible({
    timeout: 20_000,
  })
  await expect(page.getByRole('alert')).toHaveCount(0)
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/arena-22-retry-answered.png`,
    })
})
