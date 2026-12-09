import { expect, test } from '@playwright/test'
import type { Route } from '@playwright/test'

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

async function mockModels(page: import('@playwright/test').Page) {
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
      return route.fulfill({
        status: 200,
        headers: { ...CORS, 'content-type': 'text/event-stream' },
        body: sse('ok'),
      })
    }
    return route.fulfill({ status: 404, headers: CORS, body: '{}' })
  })
}

test('roundtable turns render in order and can be saved as a chat', async ({
  page,
}) => {
  const systems: string[] = []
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
      systems.push(req.postData() ?? '')
      return route.fulfill({
        status: 200,
        headers: { ...CORS, 'content-type': 'text/event-stream' },
        body: sse(`Reply number ${systems.length}`),
      })
    }
    return route.fulfill({ status: 404, headers: CORS, body: '{}' })
  })
  await page.addInitScript(() => {
    sessionStorage.setItem(
      'solid-free-chat-openrouter-api-key',
      'sk-or-e2e-fake',
    )
    localStorage.setItem('tour-seen-v1', '1')
  })
  await page.goto('/roundtable')
  await expect(page.getByRole('heading', { name: 'Roundtable' })).toBeVisible({
    timeout: 20_000,
  })
  await expect(page.getByLabel('Roundtable model')).not.toHaveValue('')
  await page.getByLabel('Roundtable topic').fill('Is tea better than coffee?')
  await page.getByRole('button', { name: /Stoic Philosopher/ }).click()
  await page.getByRole('button', { name: /Pirate Captain/ }).click()
  await page.getByLabel('Rounds').fill('1')
  await page.getByRole('button', { name: 'Start', exact: true }).click()

  const turns = page.getByTestId('roundtable-turn')
  await expect(turns).toHaveCount(2, { timeout: 20_000 })
  await expect(turns.nth(0)).toHaveAttribute(
    'data-speaker',
    'stoic-philosopher',
  )
  await expect(turns.nth(1)).toHaveAttribute('data-speaker', 'pirate-captain')
  await expect(turns.nth(0)).toContainText('Reply number 1')
  await expect(turns.nth(1)).toContainText('Reply number 2')
  expect(systems[0]).toContain(
    'You are Stoic Philosopher in a roundtable with Pirate Captain',
  )
  expect(systems[1]).toContain('Stoic Philosopher: Reply number 1')

  await page.getByLabel('Moderator message').fill('Keep it short')
  await page.getByRole('button', { name: 'Interject' }).click()
  await expect(turns).toHaveCount(3)
  await page.getByRole('button', { name: 'Another round' }).click()
  await expect(turns).toHaveCount(5, { timeout: 20_000 })
  expect(systems[2]).toContain('Moderator: Keep it short')

  await page.getByRole('button', { name: 'Save as chat' }).click()
  await expect(page.getByRole('log', { name: 'Conversation' })).toBeVisible({
    timeout: 20_000,
  })
  await expect(
    page.getByText('Is tea better than coffee?').first(),
  ).toBeVisible()
})

test('roundtable shows API key notice and disabled hint', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('tour-seen-v1', '1')
  })
  await page.goto('/roundtable')
  await expect(page.getByTestId('api-key-notice')).toBeVisible({
    timeout: 20_000,
  })
  await expect(page.getByTestId('api-key-notice')).toContainText('roundtable')
  await expect(
    page.getByRole('button', { name: 'Start', exact: true }),
  ).toBeDisabled()
  await expect(page.getByText(/Add an API key to start/i).first()).toBeVisible()
})

test('roundtable persists topic and personas across navigation', async ({
  page,
}) => {
  await page.addInitScript(() => {
    sessionStorage.setItem(
      'solid-free-chat-openrouter-api-key',
      'sk-or-e2e-fake',
    )
    localStorage.setItem('tour-seen-v1', '1')
  })
  await mockModels(page)
  await page.goto('/roundtable')
  await expect(page.getByRole('heading', { name: 'Roundtable' })).toBeVisible({
    timeout: 20_000,
  })
  await expect(page.getByLabel('Roundtable topic')).toBeVisible({
    timeout: 20_000,
  })
  await page.getByLabel('Roundtable topic').fill('Persist this topic')
  await page.getByRole('button', { name: /Pirate Captain/ }).click()
  await page.getByRole('button', { name: /Poet/ }).click()
  await expect
    .poll(() =>
      page.evaluate(() =>
        localStorage.getItem('solid-free-chat:roundtable-draft-v1'),
      ),
    )
    .toContain('Persist this topic')
  await page.goto('/about')
  await page.goto('/roundtable')
  await expect(page.getByLabel('Roundtable topic')).toHaveValue(
    'Persist this topic',
    { timeout: 20_000 },
  )
  await expect(
    page.getByRole('button', { name: /Pirate Captain/ }),
  ).toHaveAttribute('aria-pressed', 'true')
})

test('roundtable Restart confirms before clearing transcript', async ({
  page,
}) => {
  await page.addInitScript(() => {
    sessionStorage.setItem(
      'solid-free-chat-openrouter-api-key',
      'sk-or-e2e-fake',
    )
    localStorage.setItem('tour-seen-v1', '1')
  })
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
      n++
      return route.fulfill({
        status: 200,
        headers: { ...CORS, 'content-type': 'text/event-stream' },
        body: sse(`Turn ${n}`),
      })
    }
    return route.fulfill({ status: 404, headers: CORS, body: '{}' })
  })
  await page.goto('/roundtable')
  await expect(page.getByLabel('Roundtable topic')).toBeVisible({
    timeout: 20_000,
  })
  await page.getByLabel('Roundtable topic').fill('Confirm restart')
  await page.getByRole('button', { name: /Stoic Philosopher/ }).click()
  await page.getByRole('button', { name: /Pirate Captain/ }).click()
  await page.getByLabel('Rounds').fill('1')
  await expect(
    page.getByRole('button', { name: 'Start', exact: true }),
  ).toBeEnabled()
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  await expect(page.getByTestId('roundtable-turn')).toHaveCount(2, {
    timeout: 20_000,
  })
  await expect(page.getByTestId('roundtable-turn').nth(0)).toContainText(
    'Turn 1',
  )
  const native: string[] = []
  page.on('dialog', (d) => {
    native.push(d.message())
    void d.dismiss()
  })
  const ask = page.getByRole('dialog', { name: 'Restart the roundtable?' })
  await page.getByRole('button', { name: 'Restart', exact: true }).click()
  await expect(ask).toBeVisible()
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/arena-16-roundtable-restart-dialog.png`,
    })
  await page.keyboard.press('Escape')
  await expect(ask).toHaveCount(0)
  await expect(page.getByTestId('roundtable-turn').nth(0)).toContainText(
    'Turn 1',
  )
  await page.getByRole('button', { name: 'Restart', exact: true }).click()
  await ask.getByRole('button', { name: 'Restart', exact: true }).click()
  expect(native).toEqual([])
  await expect(page.getByTestId('roundtable-turn')).toHaveCount(2, {
    timeout: 20_000,
  })
  await expect(page.getByTestId('roundtable-turn').nth(0)).toContainText(
    /Turn [34]/,
  )
})

test('roundtable shows friendly error and Retry', async ({ page }) => {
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
  await page.goto('/roundtable')
  await page.getByLabel('Roundtable topic').fill('Fail please')
  await page.getByRole('button', { name: /Stoic Philosopher/ }).click()
  await page.getByRole('button', { name: /Pirate Captain/ }).click()
  await page.getByLabel('Rounds').fill('1')
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText(
    /Too many requests|Rate limited/i,
    {
      timeout: 20_000,
    },
  )
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible()
})

test('a turn whose model stays limited can carry on with the Free Models Router', async ({
  page,
}) => {
  await page.addInitScript(() => {
    sessionStorage.setItem(
      'solid-free-chat-openrouter-api-key',
      'sk-or-e2e-fake',
    )
    localStorage.setItem('tour-seen-v1', '1')
  })
  await mockModels(page)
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
        body: sse(`Router turn ${asked.length}`),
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
  await page.goto('/roundtable')
  const model = page.getByLabel('Roundtable model')
  await expect(model).not.toHaveValue('', { timeout: 20_000 })
  await model.selectOption({ value: `openrouter\n${MODEL}` })
  await page.getByLabel('Roundtable topic').fill('Limits')
  await page.getByRole('button', { name: /Stoic Philosopher/ }).click()
  await page.getByRole('button', { name: /Pirate Captain/ }).click()
  await page.getByLabel('Rounds').fill('1')
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  const offer = page.getByTestId('roundtable-try-router')
  await expect(offer).toBeVisible({ timeout: 20_000 })
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/arena-20-roundtable-offers-router.png`,
    })
  await offer.click()
  // Both personas speak, and the error turn is gone.
  await expect(page.getByText(/Router turn \d+/)).toHaveCount(2, {
    timeout: 20_000,
  })
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(model).toHaveValue(/openrouter\/free/)
  expect(asked.filter((m) => m === 'openrouter/free')).toHaveLength(2)
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/arena-20-roundtable-router-finished.png`,
    })
})

test('leaving mid-turn stops the table; Continue finishes it', async ({
  page,
}) => {
  await page.addInitScript(() => {
    if (window !== window.top) return
    sessionStorage.setItem(
      'solid-free-chat-openrouter-api-key',
      'sk-or-e2e-fake',
    )
    localStorage.setItem('tour-seen-v1', '1')
  })
  await mockModels(page)
  let asked = 0
  let slow = true
  await page.route('**/api/v1/chat/completions', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    asked++
    // The second speaker is slow the first time, so we can leave mid-turn.
    if (asked === 2 && slow) await new Promise((r) => setTimeout(r, 4000))
    return route
      .fulfill({
        status: 200,
        headers: { ...CORS, 'content-type': 'text/event-stream' },
        body: sse(`Turn ${asked}`),
      })
      .catch(() => {})
  })
  await page.goto('/roundtable')
  await page.getByLabel('Roundtable topic').fill('Tea or coffee?')
  await page.getByRole('button', { name: /Stoic Philosopher/ }).click()
  await page.getByRole('button', { name: /Pirate Captain/ }).click()
  await page.getByLabel('Rounds').fill('1')
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  await expect(page.getByText('Turn 1')).toBeVisible({ timeout: 20_000 })
  await expect.poll(() => asked).toBe(2)

  // Leave while the second speaker has not said a word yet, then come back.
  await page.getByRole('link', { name: 'Chat', exact: true }).first().click()
  await expect(page).toHaveURL(/\/$/)
  slow = false
  await page.goto('/roundtable')
  const cont = page.getByTestId('roundtable-continue')
  await expect(cont).toHaveText('Continue (1 turn left)', { timeout: 20_000 })
  // The cut-off turn is not shown as a finished, empty turn.
  await expect(page.locator('main article')).toHaveCount(1)
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/arena-21-roundtable-continue.png`,
    })
  await cont.click()
  await expect(page.locator('main article')).toHaveCount(2, {
    timeout: 20_000,
  })
  await expect(page.locator('main article').nth(1)).toContainText('Turn')
  await expect(cont).toHaveCount(0)
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/arena-21-roundtable-finished.png`,
    })
})
