import { expect, test } from '@playwright/test'
import type { Page, Route } from '@playwright/test'

const MODEL = 'e2e/model:free'
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': '*',
}

const svg = (i: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><title>Mock picture ${i}</title><rect width="512" height="512" fill="hsl(${i * 40},60%,70%)"/></svg>`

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

type Mode = 'ok' | '401' | '429'

/** Mocks OpenRouter. In 'ok' mode the first `max` requests answer, the rest hang. */
async function mock(page: Page, mode: Mode = 'ok', max = 3, models = 1) {
  const count = { n: 0 }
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
          data: Array.from({ length: models }, (_, i) => ({
            id: i === 0 ? MODEL : `e2e/extra-${i}:free`,
            name: i === 0 ? 'E2E Model' : `Extra model ${i}`,
            context_length: 100000,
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
      count.n++
      if (mode === '401' || mode === '429') {
        return route.fulfill({
          status: Number(mode),
          headers: { ...CORS, 'content-type': 'application/json' },
          body: JSON.stringify({
            error:
              mode === '401'
                ? { message: 'No auth credentials found', code: 401 }
                : { message: 'Rate limit exceeded', code: 429 },
          }),
        })
      }
      if (count.n > max) return // never answers: the slot keeps "drawing"
      return route.fulfill({
        status: 200,
        headers: { ...CORS, 'content-type': 'text/event-stream' },
        body: sse(svg(count.n)),
      })
    }
    return route.fulfill({ status: 404, headers: CORS, body: '{}' })
  })
  return count
}

async function seedKey(page: Page, key = true) {
  await page.addInitScript((withKey) => {
    localStorage.setItem('tour-seen-v1', '1')
    if (withKey)
      sessionStorage.setItem(
        'solid-free-chat-openrouter-api-key',
        'sk-or-e2e-fake',
      )
  }, key)
}

function library(counts: number[]) {
  const themes = ['lighthouses in a storm', 'cats', 'robots']
  const sessions = counts.map((n, s) => ({
    id: `s${s}`,
    title: themes[s],
    prompt: themes[s],
    createdAt: Date.now() - s * 1000,
    updatedAt: Date.now() - s * 1000,
    items: Array.from({ length: n }, (_, i) => ({
      id: `p${s}-${i}`,
      n: i + 1,
      prompt: themes[s],
      title: `${themes[s].split(' ')[0]} ${i + 1}`,
      svg: svg(i + 1),
      status: 'done',
    })),
  }))
  return { sessions, currentId: sessions[0]?.id ?? null }
}

/** Writes a gallery library to IndexedDB, then opens /gallery. */
async function openGallery(page: Page, lib?: unknown) {
  if (lib) {
    await page.goto('/about')
    await page.evaluate(async (value) => {
      await new Promise<void>((resolve, reject) => {
        const req = indexedDB.open('solid-free-chat', 1)
        req.onupgradeneeded = () => req.result.createObjectStore('kv')
        req.onsuccess = () => {
          const tx = req.result.transaction('kv', 'readwrite')
          tx.objectStore('kv').put(
            JSON.stringify(value),
            'solid-free-chat-gallery-library',
          )
          tx.oncomplete = () => {
            req.result.close()
            resolve()
          }
          tx.onerror = () => reject(tx.error)
        }
        req.onerror = () => reject(req.error)
      })
    }, lib)
  }
  await page.goto('/gallery')
  await expect(
    page.getByRole('heading', { name: 'Endless gallery' }),
  ).toBeVisible()
  await expect(
    page.getByLabel('Gallery model', { exact: true }),
  ).not.toHaveValue('')
}

const done = (page: Page) =>
  page.locator('[data-testid="gallery-item"][data-status="done"]')
const prompt = (page: Page) => page.getByLabel('Gallery prompt')
const startBtn = (page: Page) =>
  page.getByRole('button', { name: /^(Start|Continue)$/ })

test('says a key is needed when none is saved', async ({ page }) => {
  await seedKey(page, false)
  await mock(page)
  await openGallery(page)
  await expect(page).toHaveTitle('Gallery · Solid Free Chat')
  await expect(page.getByText(/API key/i).first()).toBeVisible()
  await prompt(page).fill('cats')
  await expect(startBtn(page)).toBeDisabled()
})

test('first visit has no empty thread and explains the Start button', async ({
  page,
}) => {
  await seedKey(page)
  await mock(page)
  await openGallery(page)
  await expect(page.getByText('Untitled gallery')).toHaveCount(0)
  await expect(page.getByText('0 pictures')).toHaveCount(0)
  await expect(page.getByTestId('gallery-status')).toHaveText(
    'Pictures show up here as they are drawn.',
  )
  await expect(page.getByText('Type a theme to start.')).toBeVisible()
  await expect(startBtn(page)).toBeDisabled()
  await prompt(page).fill('cats')
  await expect(startBtn(page)).toBeEnabled()
  await expect(page.getByText(/until you press Stop/).last()).toBeVisible()
})

test('a picture the browser cannot paint is redrawn, not shown broken', async ({
  page,
}) => {
  await seedKey(page)
  await mock(page, 'ok', 4)
  // First reply is a complete but malformed SVG (a bare "&").
  let first = true
  await page.route('**/chat/completions', async (route) => {
    if (route.request().method() !== 'POST' || !first) return route.fallback()
    first = false
    return route.fulfill({
      status: 200,
      headers: { ...CORS, 'content-type': 'text/event-stream' },
      body: sse(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><title>Salt & pepper</title><rect width="9" height="9"/></svg>',
      ),
    })
  })
  await openGallery(page)
  await prompt(page).fill('cats')
  await startBtn(page).click()
  await expect(done(page)).toHaveCount(4)
  await expect(page.getByText('Salt & pepper')).toHaveCount(0)
  const painted = await done(page)
    .locator('img')
    .evaluateAll((imgs) =>
      imgs.map((i) => (i as HTMLImageElement).naturalWidth > 0),
    )
  expect(painted).toEqual([true, true, true, true])
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('draws, stops, and keeps pictures after a reload', async ({ page }) => {
  await seedKey(page)
  await mock(page, 'ok', 3)
  await openGallery(page)
  await prompt(page).fill('lighthouses in a storm')
  await prompt(page).press('Control+Enter')
  await expect(done(page)).toHaveCount(3)
  const stop = page.getByRole('button', { name: 'Stop', exact: true })
  await expect(stop).toBeFocused()
  await stop.click()
  await expect(page.getByTestId('gallery-status')).toHaveText(
    'Stopped. 3 pictures',
  )
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(
    page.getByRole('button', { name: 'Continue', exact: true }),
  ).toBeVisible()

  await page.reload()
  await expect(done(page)).toHaveCount(3)
  await expect(prompt(page)).toHaveValue('lighthouses in a storm')
  await expect(page.getByText('Threads (1)')).toBeVisible()
})

test('a typed theme survives leaving the page and a reload', async ({
  page,
}) => {
  await seedKey(page)
  await mock(page)
  await openGallery(page)
  await prompt(page).fill('a theme I have not started')
  await page.goto('/about')
  await page.goto('/gallery')
  await expect(prompt(page)).toHaveValue('a theme I have not started')
  await page.reload()
  await expect(prompt(page)).toHaveValue('a theme I have not started')
})

test('Clear, Delete thread and Delete picture can be undone', async ({
  page,
}) => {
  await seedKey(page)
  await mock(page)
  await openGallery(page, library([4, 2]))
  await expect(done(page)).toHaveCount(4)
  const toast = page.getByTestId('undo-toast')
  const undo = toast.getByRole('button', { name: 'Undo' })

  await page.getByRole('button', { name: 'Clear', exact: true }).click()
  await expect(done(page)).toHaveCount(0)
  await expect(toast).toContainText('Cleared 4 pictures.')
  await undo.click()
  await expect(done(page)).toHaveCount(4)

  await page.getByRole('button', { name: 'Delete lighthouses 2' }).click()
  await expect(done(page)).toHaveCount(3)
  await expect(toast).toContainText('lighthouses 2')
  await undo.click()
  await expect(done(page)).toHaveCount(4)

  await page
    .getByRole('button', { name: 'Delete thread: lighthouses in a storm' })
    .click()
  await expect(page.getByText('Threads (1)')).toBeVisible()
  await expect(prompt(page)).toHaveValue('cats')
  await undo.click()
  await expect(page.getByText('Threads (2)')).toBeVisible()
  await expect(prompt(page)).toHaveValue('lighthouses in a storm')
  await expect(done(page)).toHaveCount(4)

  // The undo is saved too.
  await page.reload()
  await expect(page.getByText('Threads (2)')).toBeVisible()
  await expect(done(page)).toHaveCount(4)
})

test('a rejected key stops at once with a plain message', async ({ page }) => {
  await seedKey(page)
  const count = await mock(page, '401')
  await openGallery(page)
  await prompt(page).fill('cats')
  await startBtn(page).click()
  await expect(page.getByRole('alert')).toHaveText(
    'The API key was rejected. Check the key on the chat page, then press Start again.',
  )
  await expect(startBtn(page)).toBeEnabled()
  // One wave of four parallel tries, no retries.
  expect(count.n).toBeLessThanOrEqual(4)
})

test('a rate limit waits and retries before giving up', async ({ page }) => {
  test.slow()
  await seedKey(page)
  await page.clock.install()
  const count = await mock(page, '429')
  await openGallery(page)
  await prompt(page).fill('cats')
  await startBtn(page).click()
  // Timers are frozen, so step time forward by hand.
  const status = page.getByTestId('gallery-status')
  const alert = page.getByRole('alert')
  // Any wait counts: four pictures share the line, so one exact number of
  // seconds may be on screen for only a few milliseconds.
  const waiting = async () =>
    /Rate limited, retrying in \d+s/.test((await status.textContent()) ?? '')
  // The request pool retries each request first (shorter waits, also shown).
  for (let i = 0; i < 240 && !(await waiting()); i++) {
    await page.clock.runFor(500)
    await page.waitForTimeout(50)
  }
  await expect(status).toContainText(/Rate limited, retrying in \d+s/)
  await expect(alert).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible()
  // Four pictures at once; the shared request pool may retry each a few times.
  const firstWave = count.n
  expect(firstWave).toBeLessThanOrEqual(16)

  for (let i = 0; i < 40 && !(await alert.count()); i++) {
    await page.clock.runFor(15_000)
    await page.waitForTimeout(100)
  }
  await expect(alert).toContainText('rate limited right now')
  expect(count.n).toBeGreaterThan(firstWave)
  // Two rounds at most: it must not keep hammering a rate-limited model.
  expect(count.n).toBeLessThanOrEqual(32)
  await expect(startBtn(page)).toBeEnabled()
})

test('a model that never answers ends the run with a message, not silence', async ({
  page,
}) => {
  test.slow()
  await seedKey(page)
  await page.clock.install()
  // Every picture request is accepted and then never answered.
  await mock(page, 'ok', 0)
  await openGallery(page)
  await prompt(page).fill('cats')
  await startBtn(page).click()
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible()
  const alert = page.getByRole('alert')
  // Timers are frozen, so step time forward by hand (up to 40 minutes).
  for (let i = 0; i < 160 && !(await alert.count()); i++) {
    await page.clock.runFor(15_000)
    await page.waitForTimeout(100)
  }
  await expect(alert).toContainText(
    /Could not reach|stopped responding|timed out/i,
  )
  await expect(startBtn(page)).toBeEnabled()
  await expect(
    page.locator('[data-testid="gallery-item"][data-status="drawing"]'),
  ).toHaveCount(0)
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/gallery-29-silent-model-explained.png`,
    })
})

test('a model that goes quiet mid-picture ends the run with a message', async ({
  page,
}) => {
  test.slow()
  await seedKey(page)
  await page.clock.install()
  await mock(page)
  // Each picture starts, then the line stays open with only keep-alive
  // comments: bytes keep arriving, but no more of the drawing ever does.
  await page.addInitScript((model) => {
    const real = window.fetch.bind(window)
    window.fetch = (input, init) => {
      const url =
        typeof input === 'string'
          ? input
          : String((input as Request).url ?? input)
      if (!url.includes('/chat/completions')) return real(input, init)
      const enc = new TextEncoder()
      const first = `data: ${JSON.stringify({
        id: 'gen-e2e',
        object: 'chat.completion.chunk',
        created: 1,
        model,
        choices: [
          {
            index: 0,
            delta: {
              role: 'assistant',
              content:
                '<svg viewBox="0 0 100 100"><rect width="100" height="60" fill="#38bdf8"/>',
            },
            finish_reason: null,
          },
        ],
      })}\n\n`
      let timer: ReturnType<typeof setInterval> | undefined
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(enc.encode(first))
          timer = setInterval(
            () => c.enqueue(enc.encode(': keep-alive\n\n')),
            10_000,
          )
          init?.signal?.addEventListener('abort', () => {
            clearInterval(timer)
            try {
              c.error(new DOMException('Aborted', 'AbortError'))
            } catch {
              /* already closed */
            }
          })
        },
        cancel() {
          clearInterval(timer)
        },
      })
      return Promise.resolve(
        new Response(body, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
      )
    }
  }, MODEL)
  await openGallery(page)
  await prompt(page).fill('cats')
  await startBtn(page).click()
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible()
  await expect(
    page.locator('[data-testid="gallery-item"][data-status="drawing"]').first(),
  ).toBeVisible()
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/gallery-30-quiet-mid-picture-drawing.png`,
    })
  const alert = page.getByRole('alert')
  for (let i = 0; i < 160 && !(await alert.count()); i++) {
    await page.clock.runFor(15_000)
    await page.waitForTimeout(100)
  }
  await expect(alert).toContainText('The model stopped responding')
  await expect(startBtn(page)).toBeEnabled()
  await expect(
    page.locator('[data-testid="gallery-item"][data-status="drawing"]'),
  ).toHaveCount(0)
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/gallery-30-quiet-mid-picture-explained.png`,
    })
})

test('preview dialog: arrows, ends, delete, focus return', async ({ page }) => {
  await seedKey(page)
  await mock(page)
  await openGallery(page, library([3]))
  const opener = page.getByRole('button', {
    name: 'View lighthouses 1 full size',
  })
  await opener.click()
  const dialog = page.getByRole('dialog', { name: 'Picture preview' })
  await expect(dialog).toBeVisible()
  const pos = page.getByTestId('gallery-position')
  await expect(pos).toHaveText('1 / 3')
  await expect(
    dialog.getByRole('button', { name: 'Previous picture' }),
  ).toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('ArrowLeft')
  await expect(pos).toHaveText('1 / 3')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await expect(pos).toHaveText('3 / 3')
  await expect(
    dialog.getByRole('button', { name: 'Next picture' }),
  ).toHaveAttribute('aria-disabled', 'true')
  await expect(dialog.getByRole('button', { name: 'Download' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(opener).toBeFocused()

  await opener.click()
  await dialog.getByRole('button', { name: 'Delete' }).click()
  await expect(dialog).toBeHidden()
  await expect(done(page)).toHaveCount(2)
  await page
    .getByTestId('undo-toast')
    .getByRole('button', { name: 'Undo' })
    .click()
  await expect(done(page)).toHaveCount(3)
})

test('phone: controls fit and nothing overflows', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 })
  await seedKey(page)
  // Enough models for the filter box to show next to the model list.
  await mock(page, 'ok', 3, 12)
  const lib = library([6, 2])
  lib.sessions[0].title =
    'a very long gallery theme that keeps going and going so it must be cut'
  await openGallery(page, lib)
  await expect(done(page)).toHaveCount(6)
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  )
  expect(overflow).toBe(0)
  await expect(page.getByLabel('Filter Gallery model')).toBeVisible()
  const box = await page
    .getByLabel('Gallery model', { exact: true })
    .boundingBox()
  expect(box!.width).toBeGreaterThan(200)
})

test('a run that gives up on a limited model offers the Free Models Router', async ({
  page,
}) => {
  test.slow()
  await seedKey(page)
  await page.clock.install()
  await mock(page)
  const asked: string[] = []
  let drawn = 0
  await page.route('**/api/v1/chat/completions', (route) => {
    const req = route.request()
    if (req.method() !== 'POST') return route.fallback()
    const model = String((req.postDataJSON() as { model?: string }).model)
    asked.push(model)
    if (model === 'openrouter/free') {
      if (++drawn > 2) return // later pictures never answer
      return route.fulfill({
        status: 200,
        headers: { ...CORS, 'content-type': 'text/event-stream' },
        body: sse(svg(drawn)),
      })
    }
    return route.fulfill({
      status: 429,
      headers: { ...CORS, 'content-type': 'application/json' },
      body: JSON.stringify({
        error: { message: 'Rate limit exceeded', code: 429 },
      }),
    })
  })
  await openGallery(page)
  await page
    .getByLabel('Gallery model', { exact: true })
    .selectOption({ value: `openrouter\n${MODEL}` })
  await prompt(page).fill('cats')
  await startBtn(page).click()
  const alert = page.getByRole('alert')
  // Timers are frozen: step through the waits until the run gives up.
  for (let i = 0; i < 80 && !(await alert.count()); i++) {
    await page.clock.runFor(5_000)
    await page.waitForTimeout(50)
  }
  await expect(alert).toContainText('rate limited right now')
  const offer = page.getByTestId('gallery-try-router')
  await expect(offer).toBeVisible()
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/gallery-31-limited-offers-router.png`,
    })
  await offer.click()
  for (let i = 0; i < 40 && (await done(page).count()) < 2; i++) {
    await page.clock.runFor(500)
    await page.waitForTimeout(50)
  }
  await expect(done(page)).toHaveCount(2)
  await expect(alert).toHaveCount(0)
  await expect(page.getByLabel('Gallery model', { exact: true })).toHaveValue(
    /openrouter\/free/,
  )
  expect(asked.at(-1)).toBe('openrouter/free')
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/gallery-31-router-drawing.png`,
    })
  await page.getByRole('button', { name: 'Stop' }).click()
  await expect(startBtn(page)).toBeEnabled()
})

test('Finish drawing completes the pictures already started and starts no new ones', async ({
  page,
}) => {
  await seedKey(page)
  await mock(page, 'ok', 0)
  // Hold every picture mid-draw until the test lets it finish.
  const held: Route[] = []
  await page.route('https://openrouter.ai/api/v1/chat/completions', (route) => {
    if (route.request().method() === 'OPTIONS')
      return route.fulfill({ status: 204, headers: CORS })
    held.push(route)
  })
  await openGallery(page)
  await prompt(page).fill('lighthouses in a storm')
  await startBtn(page).click()
  const drawing = page.locator(
    '[data-testid="gallery-item"][data-status="drawing"]',
  )
  await expect(drawing).toHaveCount(4)
  await expect.poll(() => held.length).toBe(4)

  await page.getByRole('button', { name: 'Finish drawing' }).click()
  await expect(page.getByTestId('gallery-status')).toContainText(
    'Finishing the 4 pictures already started…',
  )
  await expect(page.getByRole('button', { name: 'Finishing…' })).toBeDisabled()
  // Stop is still there to drop them instead.
  await expect(
    page.getByRole('button', { name: 'Stop', exact: true }),
  ).toBeEnabled()
  await expect(drawing).toHaveCount(4)
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/gallery-33-finishing-started-pictures.png`,
    })

  for (const [i, route] of held.entries())
    await route.fulfill({
      status: 200,
      headers: { ...CORS, 'content-type': 'text/event-stream' },
      body: sse(svg(i + 1)),
    })
  await expect(done(page)).toHaveCount(4)
  await expect(page.getByTestId('gallery-status')).toHaveText(
    'Finished. 4 pictures',
  )
  await expect(drawing).toHaveCount(0)
  await expect(page.getByRole('alert')).toHaveCount(0)
  // Nothing new was started after Finish.
  expect(held.length).toBe(4)
  await expect(
    page.getByRole('button', { name: 'Continue', exact: true }),
  ).toBeEnabled()
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/gallery-33-finished.png`,
    })
})
