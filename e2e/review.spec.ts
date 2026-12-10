import { expect, test } from '@playwright/test'
import type { Page, Route } from '@playwright/test'

const MODEL = 'e2e/model:free'
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': '*',
}

const SAMPLE =
  'Teh quick brown fox jumps over the lazy dog. This sentence is kinda vague and could use sharper wording for readers.'

const COMMENTS = [
  {
    kind: 'grammar',
    quote: 'Teh',
    comment: 'Spelling',
    suggestion: 'The',
  },
  {
    kind: 'clarity',
    quote: 'kinda vague',
    comment: 'Be specific',
    suggestion: 'unclear',
  },
  {
    kind: 'tone',
    quote: 'lazy dog',
    comment: 'Cliché opener',
  },
]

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

async function mockModels(page: Page) {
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
              context_length: 8000,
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
    return route.fallback()
  })
}

async function mockChat(
  page: Page,
  reply: string,
  opts: { status?: number; delayMs?: number } = {},
) {
  const bodies: string[] = []
  await page.route('**/api/v1/chat/completions', async (route: Route) => {
    const req = route.request()
    if (req.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: CORS })
    }
    bodies.push(req.postData() ?? '')
    if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs))
    if (opts.status && opts.status >= 400) {
      return route.fulfill({
        status: opts.status,
        headers: { ...CORS, 'content-type': 'application/json' },
        body: JSON.stringify({
          error: { message: reply || `HTTP ${opts.status}` },
        }),
      })
    }
    return route.fulfill({
      status: 200,
      headers: { ...CORS, 'content-type': 'text/event-stream' },
      body: sse(reply),
    })
  })
  return bodies
}

async function withKey(page: Page) {
  await page.addInitScript(() => {
    if (window !== window.top) return
    sessionStorage.setItem(
      'solid-free-chat-openrouter-api-key',
      'sk-or-e2e-fake',
    )
    localStorage.setItem('tour-seen-v1', '1')
  })
}

test('no key shows notice up front', async ({ page }) => {
  await mockModels(page)
  await page.goto('/review')
  await expect(
    page.getByRole('heading', { name: 'Writing review' }),
  ).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('api-key-notice')).toContainText(
    'Add an API key',
  )
  await expect(page.getByRole('button', { name: 'Review' })).toBeDisabled()
})

test('draft survives reload; Ctrl+Enter runs review; accept/undo/copy', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await mockModels(page)
  const bodies = await mockChat(page, JSON.stringify(COMMENTS))
  await withKey(page)
  await page.goto('/review')
  await expect(
    page.getByRole('heading', { name: 'Writing review' }),
  ).toBeVisible({ timeout: 20_000 })

  await page.getByLabel('Writing to review').fill(SAMPLE)
  await page.getByRole('button', { name: 'Copy edit' }).click()
  await expect(page.getByRole('button', { name: 'Copy edit' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await page.reload()
  await expect(page.getByLabel('Writing to review')).toHaveValue(SAMPLE)
  await expect(page.getByRole('button', { name: 'Copy edit' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )

  await page.getByLabel('Writing to review').press('Control+Enter')
  await expect(page.getByText('3 comments remaining')).toBeVisible()
  expect(bodies.length).toBeGreaterThan(0)
  expect(bodies[0]).toContain('copy editor')

  await page
    .getByRole('button', { name: 'Accept', exact: true })
    .first()
    .click()
  await expect(page.getByText('2 comments remaining')).toBeVisible()
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(page.getByText('3 comments remaining')).toBeVisible()

  await page.getByRole('button', { name: 'Accept all' }).click()
  await expect(page.getByText(/comment/)).toBeVisible()

  await page.getByRole('button', { name: 'Copy text' }).click()
  await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible()
})

test('zero comments shows no issues found', async ({ page }) => {
  await mockModels(page)
  await mockChat(page, '[]')
  await withKey(page)
  await page.goto('/review')
  await page.getByLabel('Writing to review').fill(SAMPLE)
  await page.getByRole('button', { name: 'Review' }).click()
  await expect(page.getByText('No issues found.')).toBeVisible()
  await expect(page.getByText('All feedback handled.')).toHaveCount(0)
})

test('401 shows friendly error and leaves text editable', async ({ page }) => {
  await mockModels(page)
  await mockChat(page, 'Unauthorized', { status: 401 })
  await withKey(page)
  await page.goto('/review')
  await page.getByLabel('Writing to review').fill(SAMPLE)
  await page.getByRole('button', { name: 'Review' }).click()
  await expect(page.getByRole('alert')).toContainText(/API key|rejected/i, {
    timeout: 20_000,
  })
  await expect(page.getByLabel('Writing to review')).toBeVisible()
  await expect(page.getByLabel('Writing to review')).toHaveValue(SAMPLE)
})

test('highlight and comment are keyboard accessible and scroll-linked', async ({
  page,
}) => {
  await mockModels(page)
  await mockChat(page, JSON.stringify(COMMENTS))
  await withKey(page)
  await page.setViewportSize({ width: 390, height: 780 })
  await page.goto('/review')
  await page.getByLabel('Writing to review').fill(SAMPLE + '\n\n' + SAMPLE)
  await page.getByRole('button', { name: 'Review' }).click()
  await expect(page.getByText('3 comments remaining')).toBeVisible()

  const mark = page.locator('[id^="review-mark-"]').first()
  await mark.click()
  await expect(page.locator('[id^="review-comment-"]').first()).toHaveAttribute(
    'aria-pressed',
    'true',
  )

  const comment = page.locator('[id^="review-comment-"]').nth(1)
  await comment.focus()
  await page.keyboard.press('Enter')
  await expect(comment).toHaveAttribute('aria-pressed', 'true')
})

test('Stop cancels a slow review', async ({ page }) => {
  await mockModels(page)
  await mockChat(page, JSON.stringify(COMMENTS), { delayMs: 30_000 })
  await withKey(page)
  await page.goto('/review')
  await page.getByLabel('Writing to review').fill(SAMPLE)
  await page.getByRole('button', { name: 'Review' }).click()
  await expect(page.getByTestId('review-loading')).toBeVisible()
  await page.getByRole('button', { name: 'Stop' }).click()
  await expect(page.getByText('Review stopped.')).toBeVisible()
  await expect(page.getByLabel('Writing to review')).toBeVisible()
  await expect(page.getByLabel('Writing to review')).toHaveValue(SAMPLE)
})

test('a model that stays limited hands the review to the Free Models Router', async ({
  page,
}) => {
  await mockModels(page)
  await mockChat(page, JSON.stringify(COMMENTS))
  const asked: string[] = []
  await page.route('**/api/v1/chat/completions', (route) => {
    const req = route.request()
    if (req.method() !== 'POST') return route.fallback()
    const model = String((req.postDataJSON() as { model?: string }).model)
    asked.push(model)
    if (model === 'openrouter/free') return route.fallback()
    // "tokens per minute" is a hard limit: the request pool does not wait on it.
    return route.fulfill({
      status: 429,
      headers: { ...CORS, 'content-type': 'application/json' },
      body: JSON.stringify({
        error: { message: 'Input tokens per minute limit exceeded' },
      }),
    })
  })
  await withKey(page)
  await page.goto('/review')
  await expect(
    page.getByRole('heading', { name: 'Writing review' }),
  ).toBeVisible({ timeout: 20_000 })
  const model = page.getByLabel('Model', { exact: true })
  await expect(model).not.toHaveValue('', { timeout: 20_000 })
  await model.selectOption({ label: 'E2E Model' })
  await page.getByLabel('Writing to review').fill(SAMPLE)
  await page.getByRole('button', { name: 'Review' }).click()
  await expect(
    page.getByText('Free Models Router did this review'),
  ).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText('Spelling').first()).toBeVisible()
  expect(asked[0]).toBe(MODEL)
  expect(asked.at(-1)).toBe('openrouter/free')
  await expect(page.getByRole('alert')).toHaveCount(0)
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/review-13-router-fallback.png`,
    })
})

test('a reply the app cannot read is not passed off as "No issues found"', async ({
  page,
}) => {
  await mockModels(page)
  const prose = 'Here are my thoughts: the draft has a few spelling slips.'
  const bodies = await mockChat(page, prose)
  await withKey(page)
  await page.goto('/review')
  await page.getByLabel('Writing to review').fill(SAMPLE)
  await page.getByRole('button', { name: 'Review' }).click()
  const alert = page.getByRole('alert')
  await expect(alert).toContainText('not with a list of comments', {
    timeout: 20_000,
  })
  await expect(page.getByText('No issues found.')).toHaveCount(0)
  // It asked once more before giving up.
  expect(bodies.length).toBe(2)
  await expect(page.getByLabel('Writing to review')).toHaveValue(SAMPLE)
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/review-14-unreadable-reply.png`,
    })

  // Second try comes back readable: the review goes through.
  await page.unroute('**/api/v1/chat/completions')
  await mockChat(page, JSON.stringify(COMMENTS))
  await page.getByRole('button', { name: 'Review' }).click()
  await expect(page.getByText('Spelling').first()).toBeVisible({
    timeout: 20_000,
  })
  await expect(alert).toHaveCount(0)
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/review-14-review-again-works.png`,
    })
})
