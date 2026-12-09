import { expect, test } from '@playwright/test'
import type { Page, Route } from '@playwright/test'
import { QA_SHOTS } from './helpers'

const SHOTS = QA_SHOTS.replace('qa4', 'qa6')
const MODEL = 'e2e/model:free'
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': '*',
}
const CARDS = Array.from({ length: 6 }, (_, i) => ({
  q: `Question ${i + 1}?`,
  a: `Answer ${i + 1}`,
}))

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

async function mock(
  page: Page,
  reply: string | ((reqBody: string) => string),
  opts: { status?: number; delayMs?: number } = {},
) {
  const bodies: string[] = []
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
      const body = req.postData() ?? ''
      bodies.push(body)
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs))
      if (opts.status && opts.status >= 400) {
        const errText =
          typeof reply === 'string' && reply ? reply : `HTTP ${opts.status}`
        return route.fulfill({
          status: opts.status,
          headers: { ...CORS, 'content-type': 'application/json' },
          body: JSON.stringify({ error: { message: errText } }),
        })
      }
      const text = typeof reply === 'function' ? reply(body) : reply
      return route.fulfill({
        status: 200,
        headers: { ...CORS, 'content-type': 'text/event-stream' },
        body: sse(text),
      })
    }
    return route.fulfill({ status: 404, headers: CORS, body: '{}' })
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

for (const width of [1280, 390])
  test(`generate flashcards, grade with keyboard, persist, export, delete @${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 })
    const bodies = await mock(
      page,
      '```json\n' + JSON.stringify(CARDS) + '\n```',
    )
    await withKey(page)
    await page.goto('/study')
    await expect(page.getByRole('heading', { name: 'Study' })).toBeVisible({
      timeout: 20_000,
    })
    await expect(page.getByLabel('Study model')).not.toHaveValue('')
    const gen = page.getByRole('button', { name: 'Generate flashcards' })
    await expect(gen).toBeDisabled()
    await page
      .getByLabel('Study source text')
      .fill('Photosynthesis notes here.')
    await page.getByLabel('Deck name').fill('Biology')
    await expect(gen).toBeEnabled()
    await gen.click()

    await expect(page.getByTestId('card-q')).toHaveText('Question 1?')
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toContain('You write study flashcards')
    expect(bodies[0]).toContain('Photosynthesis notes here.')
    await expect(page.getByTestId('remaining')).toContainText('6 left')
    await page.screenshot({
      path: `${SHOTS}/study-review-${page.viewportSize()?.width}.png`,
    })

    // Card 1: flip with Space, grade Again -> returns at the end.
    await page.keyboard.press('Space')
    await expect(page.getByTestId('card-a')).toHaveText('Answer 1')
    await page.keyboard.press('1')
    await expect(page.getByTestId('card-q')).toHaveText('Question 2?')
    await expect(page.getByTestId('remaining')).toContainText('6 left')
    // Cards 2-6: Good (2) / Easy (3).
    for (let i = 2; i <= 6; i++) {
      await expect(page.getByTestId('card-q')).toHaveText(`Question ${i}?`)
      await page.keyboard.press('Space')
      await page.keyboard.press(i === 6 ? '3' : '2')
    }
    // Grading before flipping is ignored.
    await expect(page.getByTestId('card-q')).toHaveText('Question 1?')
    await page.keyboard.press('2')
    await expect(page.getByTestId('card-q')).toHaveText('Question 1?')
    await page.getByRole('button', { name: 'Show answer' }).click()
    await page.getByRole('button', { name: /^Good/ }).click()
    await expect(page.getByText('All caught up')).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Review all anyway' }),
    ).toBeVisible()

    await page.getByRole('button', { name: 'Back to decks' }).first().click()
    const row = page.getByTestId('deck-row')
    await expect(row).toContainText('Biology')
    await expect(row).toContainText('6 cards')
    // Again-card is due in 10 minutes -> not due now, so all 6 are scheduled.
    await expect(row.getByTestId('due-count')).toHaveText('0')
    await page.screenshot({
      path: `${SHOTS}/study-decks-${page.viewportSize()?.width}.png`,
    })

    await page.reload()
    await expect(page.getByTestId('deck-row')).toContainText('Biology')
    await expect(page.getByTestId('due-count')).toHaveText('0')

    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Export Biology as Anki TSV' }).click(),
    ])
    expect(dl.suggestedFilename()).toBe('biology.tsv')

    await page.getByRole('button', { name: 'Delete Biology' }).click()
    await page.getByRole('button', { name: 'Confirm delete Biology' }).click()
    await expect(page.getByTestId('deck-row')).toHaveCount(0)
    await expect(page.getByText('No decks yet')).toBeVisible()
  })

test('bad model output shows an error and creates no deck', async ({
  page,
}) => {
  await mock(page, 'I cannot do that.')
  await withKey(page)
  await page.goto('/study')
  await expect(page.getByLabel('Study model')).not.toHaveValue('', {
    timeout: 20_000,
  })
  await page.getByLabel('Study source text').fill('some text')
  await page.getByRole('button', { name: 'Generate flashcards' }).click()
  await expect(page.getByRole('alert')).toContainText('usable flashcards')
  await expect(page.getByTestId('deck-row')).toHaveCount(0)
})

test('no key shows the connect hint and disables generation', async ({
  page,
}) => {
  await page.route('https://openrouter.ai/api/v1/models*', (route) =>
    route.fulfill({
      status: 200,
      headers: { ...CORS, 'content-type': 'application/json' },
      body: '{"data":[]}',
    }),
  )
  await page.goto('/study')
  await expect(page.getByTestId('api-key-notice')).toContainText(
    'Add an API key',
  )
  await page.getByLabel('Study source text').fill('text')
  await expect(
    page.getByRole('button', { name: 'Generate flashcards' }),
  ).toBeDisabled()
})

test('draft survives reload and Ctrl+Enter generates', async ({ page }) => {
  await mock(page, JSON.stringify(CARDS))
  await withKey(page)
  await page.goto('/study')
  await expect(page.getByLabel('Study model')).not.toHaveValue('', {
    timeout: 20_000,
  })
  await page.getByLabel('Study source text').fill('persisted notes')
  await page.getByLabel('Deck name').fill('Draft deck')
  await page.reload()
  await expect(page.getByLabel('Study source text')).toHaveValue(
    'persisted notes',
  )
  await expect(page.getByLabel('Deck name')).toHaveValue('Draft deck')
  await page.getByLabel('Study source text').press('Control+Enter')
  await expect(page.getByTestId('card-q')).toHaveText('Question 1?')
})

test('rate limit shows a friendly error and keeps the draft', async ({
  page,
}) => {
  // "daily" makes the request pool treat this as a hard limit (no long retries).
  await mock(page, 'Rate limit exceeded: daily quota', { status: 429 })
  await withKey(page)
  await page.goto('/study')
  await expect(page.getByLabel('Study model')).not.toHaveValue('', {
    timeout: 20_000,
  })
  await page.getByLabel('Study source text').fill('keep me')
  await page.getByRole('button', { name: 'Generate flashcards' }).click()
  await expect(page.getByRole('alert')).toContainText(
    /rate|too many|daily|limited/i,
    { timeout: 20_000 },
  )
  await expect(page.getByLabel('Study source text')).toHaveValue('keep me')
})

test('caught-up deck offers practice mode; browse edits cards', async ({
  page,
}) => {
  const now = Date.now()
  await page.addInitScript(
    (deck) => {
      if (window !== window.top) return
      sessionStorage.setItem(
        'solid-free-chat-openrouter-api-key',
        'sk-or-e2e-fake',
      )
      localStorage.setItem('tour-seen-v1', '1')
      localStorage.setItem(
        'solid-free-chat-study-decks',
        JSON.stringify([deck]),
      )
    },
    {
      id: 'd1',
      name: 'Caught',
      createdAt: now,
      cards: [
        {
          id: 'c1',
          q: 'Q1?',
          a: 'A1',
          interval: 1,
          ease: 2.5,
          reps: 1,
          due: now + 86_400_000,
        },
        {
          id: 'c2',
          q: 'Q2?',
          a: 'A2',
          interval: 1,
          ease: 2.5,
          reps: 1,
          due: now + 86_400_000,
        },
      ],
    },
  )
  await page.route('https://openrouter.ai/api/v1/models*', (route) =>
    route.fulfill({
      status: 200,
      headers: { ...CORS, 'content-type': 'application/json' },
      body: '{"data":[]}',
    }),
  )
  await page.goto('/study')
  await page.getByRole('button', { name: 'Review' }).click()
  await expect(page.getByText('All caught up')).toBeVisible()
  await expect(page.getByText(/Next card due/)).toBeVisible()
  await page.getByRole('button', { name: 'Review all anyway' }).click()
  await expect(page.getByTestId('card-q')).toHaveText('Q1?')
  await expect(page.getByText('Practice', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Back to decks' }).click()
  await page.getByRole('button', { name: 'Browse cards' }).click()
  await expect(page.getByTestId('browse-card')).toHaveCount(2)
  await page.getByRole('button', { name: 'Edit' }).first().click()
  await page.getByLabel('Question', { exact: true }).fill('Edited Q?')
  await page.getByLabel('Answer', { exact: true }).fill('Edited A')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByTestId('browse-card').first()).toContainText(
    'Edited Q?',
  )
})

test('import JSON creates a deck', async ({ page }) => {
  await withKey(page)
  await page.route('https://openrouter.ai/api/v1/models*', (route) =>
    route.fulfill({
      status: 200,
      headers: { ...CORS, 'content-type': 'application/json' },
      body: '{"data":[]}',
    }),
  )
  await page.goto('/study')
  await expect(page.getByRole('heading', { name: 'Study' })).toBeVisible({
    timeout: 20_000,
  })
  const payload = JSON.stringify({
    name: 'Imported',
    cards: [
      { q: 'Hi?', a: 'Hello' },
      { q: 'Bye?', a: 'Goodbye' },
    ],
  })
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Import JSON' }).click(),
  ])
  await chooser.setFiles({
    name: 'deck.json',
    mimeType: 'application/json',
    buffer: Buffer.from(payload),
  })
  await expect(page.getByTestId('deck-row')).toContainText('Imported', {
    timeout: 10_000,
  })
  await expect(page.getByTestId('deck-row')).toContainText('2 cards')
})

test('a model that stays limited hands the deck to the Free Models Router', async ({
  page,
}) => {
  await mock(page, '```json\n' + JSON.stringify(CARDS) + '\n```')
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
  await page.goto('/study')
  const model = page.getByLabel('Study model')
  await expect(model).not.toHaveValue('', { timeout: 20_000 })
  await model.selectOption({ label: 'OpenRouter: E2E Model' })
  await page.getByLabel('Study source text').fill('Photosynthesis notes here.')
  await page.getByRole('button', { name: 'Generate flashcards' }).click()
  await expect(page.getByTestId('card-q')).toHaveText('Question 1?', {
    timeout: 30_000,
  })
  await expect(page.getByTestId('study-fallback-note')).toContainText(
    'Free Models Router wrote these cards',
  )
  expect(asked[0]).toBe(MODEL)
  expect(asked.at(-1)).toBe('openrouter/free')
  await expect(page.getByRole('alert')).toHaveCount(0)
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/study-13-router-fallback.png`,
    })
})

test('a double Generate makes one deck, and a turned card stays turned after reload', async ({
  page,
}) => {
  const bodies = await mock(page, JSON.stringify(CARDS), { delayMs: 600 })
  await withKey(page)
  await page.goto('/study')
  await expect(page.getByLabel('Study model')).not.toHaveValue('', {
    timeout: 20_000,
  })
  const source = page.getByLabel('Study source text')
  await source.fill('Notes on the water cycle.')
  await page.getByLabel('Deck name').fill('Water')
  // Ctrl+Enter twice, as fast as a held key repeats.
  await source.press('Control+Enter')
  await source.press('Control+Enter')
  await expect(page.getByTestId('card-q')).toHaveText('Question 1?')
  expect(bodies).toHaveLength(1)

  await page.keyboard.press('Space')
  await expect(page.getByTestId('card-a')).toHaveText('Answer 1')
  await page.reload()
  await expect(page.getByTestId('card-a')).toHaveText('Answer 1', {
    timeout: 20_000,
  })
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/study-14-answer-kept-after-reload.png`,
    })
  await page.getByRole('button', { name: 'Back to decks' }).first().click()
  await expect(page.getByTestId('deck-row')).toHaveCount(1)
  expect(bodies).toHaveLength(1)
})
