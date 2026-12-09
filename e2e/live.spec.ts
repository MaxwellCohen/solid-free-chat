import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

// Opt-in live checks against real OpenRouter free models.
// Run: LIVE_E2E=1 npm run test:e2e:live  (key read from env or .env.local, never logged).
function readKey(): string {
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY
  for (const f of ['.env.local', '.env']) {
    try {
      const m = /^OPENROUTER_API_KEY=(.+)$/m.exec(readFileSync(f, 'utf8'))
      if (m) return m[1].trim().replace(/^["']|["']$/g, '')
    } catch {
      /* file absent */
    }
  }
  return ''
}
const KEY = readKey()

test.skip(
  !process.env.LIVE_E2E || !KEY,
  'set LIVE_E2E=1 and OPENROUTER_API_KEY',
)
test.use({ trace: 'off', screenshot: 'off', video: 'off' })
test.describe.configure({ mode: 'serial', timeout: 420_000 })

const CHAT_MODEL = 'google/gemma-4-31b-it:free'
const TOOL_MODELS = [
  'google/gemma-4-26b-a4b-it:free',
  'google/gemma-4-31b-it:free',
  'nvidia/nemotron-3-ultra-550b-a55b:free',
  // Fallbacks for when the three above are all down at once.
  'nvidia/nemotron-3.5-super-vl:free',
  'meta/muse-ember-1.1:free',
]
// Compact is only offered past 80% of the context window (~900k chars of seed here).
// Google's free tier caps input at 16k tokens a minute, so Gemma comes last.
const COMPACT_MODELS = [
  'recursive/flint-v1.1:free',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
  'liquid/lfm-3-1.7b:free',
  'google/gemma-4-26b-a4b-it:free',
  'google/gemma-4-31b-it:free',
]
const ARENA_MODELS = [
  'google/gemma-4-31b-it:free',
  'google/gemma-4-26b-a4b-it:free',
]

test.beforeAll(async () => {
  const res = await fetch('https://openrouter.ai/api/v1/models')
  const { data } = (await res.json()) as {
    data: { id: string; pricing: Record<string, string> }[]
  }
  for (const id of new Set([
    CHAT_MODEL,
    ...COMPACT_MODELS,
    ...TOOL_MODELS,
    ...ARENA_MODELS,
  ])) {
    const m = data.find((x) => x.id === id)
    expect(m, `${id} listed`).toBeTruthy()
    expect(id.endsWith(':free')).toBe(true)
    for (const v of Object.values(m!.pricing)) expect(Number(v)).toBe(0)
  }
})

/**
 * Free models go down for minutes at a time ("high demand", 503). These
 * tests check the app, not one provider's uptime, so use whichever candidate
 * answers a tiny request right now.
 */
async function pickHealthy(candidates: string[], rounds = 1): Promise<string> {
  let model = await findHealthy(candidates)
  // Few models can do this job: give them a couple of minutes to come back.
  for (let i = 1; i < rounds && !model; i++) {
    await new Promise((r) => setTimeout(r, 20_000))
    model = await findHealthy(candidates)
  }
  test.skip(!model, `none of ${candidates.join(', ')} is answering right now`)
  return model!
}

async function findHealthy(candidates: string[]): Promise<string | undefined> {
  for (const model of candidates) {
    try {
      const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model,
          max_tokens: 4,
          messages: [{ role: 'user', content: 'hi' }],
        }),
        signal: AbortSignal.timeout(45_000),
      })
      const body = (await res.json()) as { error?: unknown }
      if (res.ok && !body.error) return model
      console.log(`[live] ${model} is not answering (${res.status}), skipping`)
    } catch {
      console.log(`[live] ${model} did not answer in time, skipping`)
    }
  }
  return undefined
}

function seed(model: string, opts: { long?: boolean; tools?: boolean } = {}) {
  const now = Date.now()
  const long = 'lorem ipsum dolor sit amet '.repeat(4200)
  const messages = opts.long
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
      c1: { id: 'c1', title: 'Live chat', updatedAt: now, skillIds: [] },
    },
    messagesByConversationId: { c1: messages },
    currentConversationId: 'c1',
    selectedModel: model,
    skills: [],
    enabledToolIds: opts.tools ? ['calculate'] : [],
  }
}

type Body = Record<string, unknown>

async function boot(page: Page, path: string, state?: unknown) {
  await page.addInitScript(
    ([k, s]) => {
      if (window !== window.top) return
      const w = window as unknown as { __sent: Body[] }
      w.__sent = []
      const orig = window.fetch.bind(window)
      window.fetch = (input, init) => {
        const url = input instanceof Request ? input.url : String(input)
        if (url.includes('openrouter.ai/api/v1/chat/completions')) {
          const rec = (t: string) => {
            try {
              w.__sent.push(JSON.parse(t))
            } catch {
              w.__sent.push({ _unparsed: typeof init?.body })
            }
          }
          if (input instanceof Request) {
            void input.clone().text().then(rec)
          } else if (typeof init?.body === 'string') {
            rec(init.body)
          } else {
            rec('')
          }
        }
        return orig(input, init)
      }
      if (sessionStorage.getItem('live-seeded')) return
      sessionStorage.setItem('live-seeded', '1')
      sessionStorage.setItem('solid-free-chat-openrouter-api-key', k as string)
      localStorage.setItem('tour-seen-v1', '1')
      if (s) localStorage.setItem('solid-free-chat:v2', JSON.stringify(s))
    },
    [KEY, state ?? null],
  )
  await page.goto(path)
}

const sentOf = (page: Page) =>
  page.evaluate(() => (window as unknown as { __sent: Body[] }).__sent)

async function send(page: Page, text: string) {
  await page.getByPlaceholder('Message…').fill(text)
  await page.getByRole('button', { name: 'Send', exact: true }).click()
}

const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })

test('1 normal send streams a non-empty reply', async ({ page }) => {
  await boot(page, '/', seed(CHAT_MODEL))
  await expect(log(page)).toBeVisible({ timeout: 20_000 })
  await send(page, 'Say hello in one short sentence.')
  await expect
    .poll(async () => ((await log(page).innerText()) ?? '').length, {
      timeout: 90_000,
    })
    .toBeGreaterThan('Say hello in one short sentence.'.length + 10)
})

test('2 calculate tool is called and result appears', async ({ page }) => {
  let ok = false
  for (const model of TOOL_MODELS) {
    const ctx = await page.context().browser()!.newContext()
    const p = await ctx.newPage()
    await boot(p, '/', seed(model, { tools: true }))
    await expect(log(p)).toBeVisible({ timeout: 20_000 })
    await send(p, 'Use the calculate tool to compute 1234*5678')
    try {
      await expect(log(p)).toContainText(/7,?006,?652/, { timeout: 90_000 })
      expect(JSON.stringify((await sentOf(p))[0])).toContain('calculate')
      ok = true
      console.log(`calculate worked with ${model}`)
    } catch {
      console.log(`calculate did NOT work with ${model}`)
    }
    await ctx.close()
    if (ok) break
  }
  expect(ok).toBe(true)
})

test('3 per-chat max tokens=20 truncates the reply', async ({ page }) => {
  await boot(page, '/', seed(CHAT_MODEL))
  await expect(log(page)).toBeVisible({ timeout: 20_000 })
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Chat settings' })
  await dialog.getByLabel('Max tokens').fill('20')
  await dialog.getByLabel('Max tokens').blur()
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await send(page, 'Write a very long essay of 800 words about the ocean.')
  await expect
    .poll(async () => (await sentOf(page)).length, { timeout: 30_000 })
    .toBeGreaterThan(0)
  const sent = await sentOf(page)
  const keys = Object.keys(sent[0]).filter((k) => /max/i.test(k))
  console.log(`max-token request keys sent: ${keys.join(',')}`)
  const limit = sent[0].max_completion_tokens ?? sent[0].max_tokens
  expect(limit).toBe(20)
  await page.waitForTimeout(15_000)
  const text = await log(page).innerText()
  console.log(`reply log length: ${text.length}`)
  expect(text.length).toBeGreaterThan(60)
  expect(text.length).toBeLessThan(600)
})

test('4 arena returns text in both columns', async ({ page }) => {
  await boot(page, '/arena')
  await expect(page.getByRole('heading', { name: 'Arena' })).toBeVisible({
    timeout: 20_000,
  })
  await page
    .getByLabel('Arena model 1', { exact: true })
    .selectOption({ value: `openrouter\n${ARENA_MODELS[0]}` })
  await page
    .getByLabel('Arena model 2', { exact: true })
    .selectOption({ value: `openrouter\n${ARENA_MODELS[1]}` })
  await page.getByLabel('Arena prompt').fill('Name a colour in one word.')
  await page.getByRole('button', { name: 'Compare' }).click()
  const cols = page.getByLabel(/ answer$/)
  await expect(cols).toHaveCount(2)
  for (const i of [0, 1]) {
    await expect
      .poll(async () => (await cols.nth(i).innerText()).trim().length, {
        timeout: 90_000,
      })
      .toBeGreaterThan(2)
  }
})

test('5 roundtable 2 personas x 1 round completes', async ({ page }) => {
  await boot(page, '/roundtable')
  await expect(page.getByRole('heading', { name: 'Roundtable' })).toBeVisible({
    timeout: 20_000,
  })
  await page.getByLabel('Roundtable model', { exact: true }).selectOption({
    value: `openrouter\n${await pickHealthy([CHAT_MODEL, ...TOOL_MODELS], 4)}`,
  })
  await page.getByLabel('Roundtable topic').fill('Is tea better than coffee?')
  await page.getByRole('button', { name: /Stoic Philosopher/ }).click()
  await page.getByRole('button', { name: /Pirate Captain/ }).click()
  await page.getByLabel('Rounds').fill('1')
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  const turns = page.getByTestId('roundtable-turn')
  await expect(turns).toHaveCount(2, { timeout: 120_000 })
  for (const i of [0, 1]) {
    await expect
      .poll(async () => (await turns.nth(i).innerText()).trim().length, {
        timeout: 90_000,
      })
      .toBeGreaterThan(20)
  }
})

test('6 follow-up suggestions yield a chip', async ({ page }) => {
  await boot(page, '/', seed(await pickHealthy(TOOL_MODELS)))
  await expect(log(page)).toBeVisible({ timeout: 20_000 })
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Chat settings' })
  await dialog.getByLabel('Suggest follow-up questions').setChecked(true)
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await send(page, 'Explain what a prime number is in two sentences.')
  await expect(
    page.getByLabel('Suggested follow-up questions').getByRole('button'),
  ).not.toHaveCount(0, { timeout: 120_000 })
})

test('12 study turns real notes into flashcards that can be graded', async ({
  page,
}) => {
  test.setTimeout(240_000)
  const model = await pickHealthy([TOOL_MODELS[2], ...TOOL_MODELS], 4)
  await boot(page, '/study', seed(model))
  await expect(page.getByRole('heading', { name: 'Study' })).toBeVisible({
    timeout: 20_000,
  })
  await pickModel(page, 'Study model', model)
  await page
    .getByLabel('Study source text')
    .fill(
      'Photosynthesis happens in chloroplasts. Plants take in carbon dioxide and water and, using light, make glucose and oxygen. Chlorophyll absorbs red and blue light and reflects green.',
    )
  await page.getByLabel('Deck name').fill('Live biology')
  await page.getByRole('button', { name: 'Generate flashcards' }).click()
  const q = page.getByTestId('card-q')
  await expect(q).toBeVisible({ timeout: 180_000 })
  expect((await q.innerText()).trim().length).toBeGreaterThan(5)
  await expect(page.getByRole('alert')).toHaveCount(0)
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/study-12-live-first-card.png`,
    })
  const before = await page.getByTestId('remaining').innerText()
  await page.keyboard.press('Space')
  await expect(page.getByTestId('card-a')).toBeVisible()
  await page.keyboard.press('3')
  await expect(page.getByTestId('remaining')).not.toHaveText(before)
  // The deck is still there after a reload.
  await page.reload()
  await expect(page.getByText('Live biology').first()).toBeVisible({
    timeout: 20_000,
  })
})

test('13 review marks up a real draft and a suggestion can be accepted', async ({
  page,
}) => {
  test.setTimeout(240_000)
  const model = await pickHealthy([TOOL_MODELS[2], ...TOOL_MODELS], 4)
  await boot(page, '/review', seed(model))
  await expect(
    page.getByRole('heading', { name: 'Writing review' }),
  ).toBeVisible({ timeout: 20_000 })
  const draft = page.getByLabel('Writing to review')
  await draft.fill(
    'Teh quick brown fox jump over the lazy dog. Their going to the park tomorow, and its going to be alot of fun for everyone who are there.',
  )
  await page.getByRole('button', { name: 'Copy edit' }).click()
  await draft.press('Control+Enter')
  await expect(page.getByText(/\d+ comments? remaining/)).toBeVisible({
    timeout: 180_000,
  })
  await expect(page.getByRole('alert')).toHaveCount(0)
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/review-12-live-comments.png`,
    })
  const accept = page.getByRole('button', { name: 'Accept', exact: true })
  const n = await accept.count()
  expect(n).toBeGreaterThan(0)
  await accept.first().click()
  await expect(accept).toHaveCount(n - 1)
  await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible()
})

test('7 compact chat produces a summary', async ({ page }) => {
  test.setTimeout(600_000)
  await boot(
    page,
    '/',
    seed(await pickHealthy(COMPACT_MODELS, 8), { long: true }),
  )
  await expect(log(page)).toBeVisible({ timeout: 20_000 })
  await page.getByRole('button', { name: 'Compact chat' }).click()
  await expect(page.getByRole('button', { name: 'Undo compact' })).toBeVisible({
    timeout: 240_000,
  })
})

async function pickModel(page: Page, label: string, modelId: string) {
  const select = page.getByLabel(label, { exact: true })
  await expect(select).not.toHaveValue('', { timeout: 30_000 })
  const value = await select.evaluate(
    (el, id) =>
      [...(el as HTMLSelectElement).options].find((o) => o.value.includes(id))
        ?.value ?? '',
    modelId,
  )
  expect(value, `${modelId} offered in ${label}`).not.toBe('')
  await select.selectOption(value)
}

test('8 gallery draws real pictures and stops cleanly', async ({ page }) => {
  await boot(page, '/gallery')
  await pickModel(page, 'Gallery model', CHAT_MODEL)
  await page.getByLabel('Gallery prompt').fill('simple geometric shapes')
  await page.getByRole('button', { name: /^(Start|Continue)$/ }).click()
  const done = page.locator('[data-testid="gallery-item"][data-status="done"]')
  await expect
    .poll(() => done.count(), { timeout: 170_000 })
    .toBeGreaterThanOrEqual(2)
  if (process.env.EVIDENCE_DIR) {
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/gallery-26-live-pictures.png`,
    })
  }
  await page.getByRole('button', { name: 'Stop' }).click()
  await expect(
    page.getByRole('button', { name: /^(Start|Continue)$/ }),
  ).toBeEnabled({ timeout: 20_000 })
  // Every finished picture really paints (no broken-image tiles).
  await expect
    .poll(() =>
      done
        .locator('img')
        .evaluateAll((imgs) =>
          imgs.every((i) => (i as HTMLImageElement).naturalWidth > 0),
        ),
    )
    .toBe(true)
  await expect(page.getByRole('alert')).toHaveCount(0)
  // Pictures survive a reload.
  const count = await done.count()
  await page.reload()
  await expect.poll(() => done.count(), { timeout: 30_000 }).toBe(count)
})

test('9 gallery explains a key the provider really rejects', async ({
  page,
}) => {
  await boot(page, '/gallery')
  // A well-formed key that the provider does not know. Built here so the
  // source holds nothing that looks like a real key.
  const fakeKey = ['sk', 'or', 'v1', '0'.repeat(64)].join('-')
  await page.evaluate(
    (key) => sessionStorage.setItem('solid-free-chat-openrouter-api-key', key),
    fakeKey,
  )
  await page.reload()
  await pickModel(page, 'Gallery model', CHAT_MODEL)
  await page.getByLabel('Gallery prompt').fill('cats')
  await page.getByRole('button', { name: /^(Start|Continue)$/ }).click()
  await expect(page.getByRole('alert')).toContainText(
    'The API key was rejected',
    { timeout: 60_000 },
  )
  if (process.env.EVIDENCE_DIR) {
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/gallery-27-live-rejected-key.png`,
    })
  }
  await expect(
    page.getByRole('button', { name: /^(Start|Continue)$/ }),
  ).toBeEnabled()
})

test('10 dev agent edits, takes a follow-up, and History restores', async ({
  page,
}) => {
  await page.addInitScript(
    (model) => {
      if (window !== window.top) return
      localStorage.setItem(
        'solid-free-chat-tool-model',
        JSON.stringify({ providerId: 'openrouter', modelId: model }),
      )
    },
    // The Nvidia model has been the steadiest for tool calls.
    await pickHealthy([TOOL_MODELS[2], ...TOOL_MODELS], 4),
  )
  await boot(page, '/dev')
  const app = page.frameLocator('iframe[title="Preview"]').locator('#app')
  await expect(app).toBeAttached({ timeout: 30_000 })
  const box = page.getByPlaceholder('Describe what to build…')
  await expect(box).toBeEditable()
  const notice = page.getByRole('main').getByRole('status')
  // What the provider answered, for the failure report below.
  const wire: string[] = []
  page.on('response', (r) => {
    if (!r.url().includes('/chat/completions')) return
    if (r.request().method() !== 'POST') return
    void r
      .text()
      .then((body) => {
        const err = /"error"\s*:\s*\{[^}]{0,300}/.exec(body)
        wire.push(`${r.status()}${err ? ' ' + err[0] : ''}`)
      })
      .catch(() => wire.push(`${r.status()} (body unread)`))
  })
  // When a step fails, say what the page showed (a live model can also
  // just not edit). Nothing secret is on screen.
  const explain = async (step: string, e: unknown): Promise<never> => {
    const [alerts, reply, status, activity] = await Promise.all([
      page.getByRole('alert').allInnerTexts(),
      page.getByRole('group', { name: 'Agent reply' }).allInnerTexts(),
      page.getByRole('main').getByRole('status').allInnerTexts(),
      page.getByLabel('What the agent has done so far').allInnerTexts(),
    ])
    console.log(
      `dev page at "${step}":`,
      JSON.stringify({ alerts, reply, status, activity, wire }).slice(0, 2500),
    )
    throw e
  }

  await box.fill(
    'Replace main.js with one line that sets the text of #app to exactly "Hello live". Nothing else.',
  )
  await page.keyboard.press('Control+Enter')
  await expect(app)
    .toContainText('Hello live', { timeout: 170_000 })
    .catch((e: unknown) => explain('first edit', e))
  await expect(notice)
    .toContainText('Done', { timeout: 60_000 })
    .catch((e: unknown) => explain('Done', e))

  await box.fill('Now change that text to exactly "Goodbye live".')
  await page.keyboard.press('Control+Enter')
  await expect(app)
    .toContainText('Goodbye live', { timeout: 170_000 })
    .catch((e: unknown) => explain('follow-up edit', e))
  await expect(notice)
    .toContainText('Done', { timeout: 60_000 })
    .catch((e: unknown) => explain('Done', e))

  await page.getByRole('tab', { name: 'History' }).click()
  const restores = page.getByRole('button', { name: /^Restore files from/ })
  await expect(restores).toHaveCount(2)
  // The entry for the follow-up holds the files from just before it.
  await page
    .getByRole('button', { name: /^Restore files from Before: Now change/ })
    .click()
  await expect(app).toContainText('Hello live', { timeout: 30_000 })
  if (process.env.EVIDENCE_DIR) {
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/dev-31-live-follow-up-restored.png`,
    })
  }

  // The project a real model wrote also opens in its own tab.
  const [tab] = await Promise.all([
    page.context().waitForEvent('page'),
    page.getByRole('button', { name: 'Open in new tab' }).click(),
  ])
  await expect(tab.frameLocator('iframe').locator('#app')).toContainText(
    'Hello live',
    { timeout: 30_000 },
  )
  if (process.env.EVIDENCE_DIR) {
    await tab.screenshot({
      path: `${process.env.EVIDENCE_DIR}/dev-35-live-open-in-new-tab.png`,
    })
  }
  await tab.close()
})

// Uses up the per-minute allowance on purpose, so it only runs when asked:
// LIVE_RATE_LIMIT=1. Run it last; other live tests would be refused after it.
test('11 gallery rides out a rate limit the provider really sends', async ({
  page,
  request,
}) => {
  test.skip(!process.env.LIVE_RATE_LIMIT, 'set LIVE_RATE_LIMIT=1 to run')
  const ask = () =>
    request
      .post('https://openrouter.ai/api/v1/chat/completions', {
        headers: { authorization: `Bearer ${KEY}` },
        data: {
          model: CHAT_MODEL,
          max_tokens: 1,
          messages: [{ role: 'user', content: 'hi' }],
        },
      })
      .then((r) => r.status())
      .catch(() => 0)
  let refused = false
  for (let batch = 0; batch < 3 && !refused; batch++) {
    const codes = await Promise.all(Array.from({ length: 40 }, ask))
    refused = codes.includes(429)
  }
  test.skip(!refused, 'the provider did not rate limit 120 quick requests')

  await boot(page, '/gallery')
  await pickModel(page, 'Gallery model', CHAT_MODEL)
  await page.getByLabel('Gallery prompt').fill('simple geometric shapes')
  const refusals: number[] = []
  page.on('response', (r) => {
    if (r.url().includes('/chat/completions') && r.status() === 429)
      refusals.push(Date.now())
  })
  await page.getByRole('button', { name: /^(Start|Continue)$/ }).click()
  // Keep the limit hot while the gallery makes its first requests.
  const pressure = Promise.all(Array.from({ length: 40 }, ask))

  const status = page.getByTestId('gallery-status')
  const done = page.locator('[data-testid="gallery-item"][data-status="done"]')
  const alert = page.getByRole('alert')
  const start = page.getByRole('button', { name: /^(Start|Continue)$/ })
  // While drawing there is no Start button at all; isEnabled() would wait for one.
  const ended = async () => (await start.count()) > 0 && start.isEnabled()
  const seen = new Set<string>()
  let shot = false
  // Until the run ends by itself or pictures arrive despite the limit.
  await expect
    .poll(
      async () => {
        const text = ((await status.textContent()) ?? '').trim()
        if (text) seen.add(text.replace(/\d+/g, 'N'))
        if (!shot && /rate limited/i.test(text) && process.env.EVIDENCE_DIR) {
          shot = true
          await page.screenshot({
            path: `${process.env.EVIDENCE_DIR}/gallery-28-live-rate-limit-waiting.png`,
          })
        }
        return (await done.count()) >= 1 || (await ended())
      },
      { timeout: 330_000, intervals: [500] },
    )
    .toBe(true)
  await pressure
  console.log('gallery statuses seen:', JSON.stringify([...seen]))
  console.log('real 429 replies seen by the page:', refusals.length)
  expect(refusals.length).toBeGreaterThan(0)
  // The wait was explained while it happened.
  expect([...seen].some((s) => /rate limited/i.test(s))).toBe(true)

  if (await ended()) {
    // Gave up: it must say why, and leave no half-drawn tiles behind.
    await expect(alert).toContainText('rate limited')
    await expect(
      page.locator('[data-testid="gallery-item"][data-status="drawing"]'),
    ).toHaveCount(0)
  } else {
    await page.getByRole('button', { name: 'Stop' }).click()
    await expect(start).toBeEnabled({ timeout: 20_000 })
    // The run may have given up on the limit just before Stop (it was
    // finishing pictures already started): then it says why, and only why.
    if (await alert.count()) await expect(alert).toContainText('rate limited')
    await expect(
      page.locator('[data-testid="gallery-item"][data-status="drawing"]'),
    ).toHaveCount(0)
  }
  if (process.env.EVIDENCE_DIR) {
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/gallery-28-live-rate-limit-outcome.png`,
    })
  }
})
