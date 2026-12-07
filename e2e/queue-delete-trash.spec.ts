import { expect, test } from '@playwright/test'
import type { Page, Route } from '@playwright/test'
import { seedChats } from './helpers'

const MODEL = 'e2e/model:free'
const OTHER_MODEL = 'e2e/other:free'
const CONTINUE_PROMPT =
  'Please continue from where you left off. Do not repeat what you already wrote.'
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': '*',
}

type ChatBody = { model?: string; messages?: { role: string }[] }
type Reply = {
  text?: string
  finish?: 'stop' | 'length'
  status?: number
  /** Resolves when the reply may be sent, to hold a run open. */
  gate?: Promise<void>
}

function sse(text: string, finish: string) {
  const chunk = (delta: object, finishReason: string | null, extra = {}) =>
    `data: ${JSON.stringify({
      id: 'gen-e2e',
      object: 'chat.completion.chunk',
      created: 1,
      model: MODEL,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...extra,
    })}\n\n`
  return (
    chunk({ role: 'assistant', content: text }, null) +
    chunk({}, finish, {
      usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
    }) +
    'data: [DONE]\n\n'
  )
}

const model = (id: string, name: string) => ({
  id,
  name,
  context_length: 1000,
  pricing: { prompt: '0', completion: '0' },
  architecture: { input_modalities: ['text'], output_modalities: ['text'] },
  supported_parameters: ['temperature', 'max_tokens'],
})

/** Mocks OpenRouter; `reply` picks the answer for the nth chat request. */
async function mockOpenRouter(
  page: Page,
  reply: (n: number, body: ChatBody) => Reply,
) {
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
          data: [model(MODEL, 'E2E Model'), model(OTHER_MODEL, 'Other Model')],
        }),
      })
    }
    if (url.includes('/chat/completions')) {
      const body = JSON.parse(req.postData() ?? '{}') as ChatBody
      requests.push(body)
      const r = reply(requests.length, body)
      await r.gate
      if (r.status) {
        return route.fulfill({
          status: r.status,
          headers: { ...CORS, 'content-type': 'application/json' },
          body: JSON.stringify({
            error: { message: r.text ?? 'error', code: r.status },
          }),
        })
      }
      return route.fulfill({
        status: 200,
        headers: { ...CORS, 'content-type': 'text/event-stream' },
        body: sse(r.text ?? 'Mocked reply', r.finish ?? 'stop'),
      })
    }
    return route.fulfill({ status: 404, headers: CORS, body: '{}' })
  })
  return requests
}

function seed(titles: string[] = ['Alpha']) {
  return {
    ...seedChats(titles.map((title, i) => ({ id: `c${i + 1}`, title }))),
    selectedModel: MODEL,
  }
}

async function open(page: Page, state: unknown) {
  await page.addInitScript((s) => {
    if (window !== window.top) return
    if (sessionStorage.getItem('e2e-seeded')) return
    sessionStorage.setItem('e2e-seeded', '1')
    sessionStorage.setItem(
      'solid-free-chat-openrouter-api-key',
      'sk-or-e2e-fake',
    )
    localStorage.setItem('tour-seen-v1', '1')
    localStorage.setItem('solid-free-chat-sidebar-open', '1')
    localStorage.setItem('solid-free-chat:v2', JSON.stringify(s))
  }, state)
  await page.goto('/')
  await expect(page.getByRole('log', { name: 'Conversation' })).toBeVisible({
    timeout: 20_000,
  })
}

const composer = (page: Page) => page.getByPlaceholder('Message…')
const userTexts = (body: ChatBody) =>
  JSON.stringify(body.messages?.filter((m) => m.role === 'user'))

test('a message sent mid-reply is queued, then sent when the reply ends', async ({
  page,
}) => {
  let release = () => {}
  const gate = new Promise<void>((r) => (release = r))
  const requests = await mockOpenRouter(page, (n) =>
    n === 1 ? { text: 'First reply', gate } : { text: 'Second reply' },
  )
  await open(page, seed())

  await composer(page).fill('first question')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect.poll(() => requests.length).toBe(1)

  // Cancel puts the queued text back in the composer.
  const queue = page.getByRole('button', { name: 'Queue', exact: true })
  await composer(page).fill('queued question')
  await queue.click()
  await expect(page.getByText('Next: queued question')).toBeVisible()
  await expect(composer(page)).toHaveValue('')
  await expect(queue).toBeDisabled()
  await page.getByRole('button', { name: 'Cancel queued message' }).click()
  await expect(composer(page)).toHaveValue('queued question')

  await queue.click()
  await expect(page.getByText('Next: queued question')).toBeVisible()
  expect(requests).toHaveLength(1)

  release()
  await expect(page.getByText('Second reply')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText('First reply')).toBeVisible()
  await expect(page.getByText('Next: queued question')).toBeHidden()
  expect(requests).toHaveLength(2)
  expect(userTexts(requests[1])).toContain('queued question')
  expect(JSON.stringify(requests[1].messages)).toContain('First reply')
})

test('a queued message waits when the reply fails', async ({ page }) => {
  let release = () => {}
  const gate = new Promise<void>((r) => (release = r))
  const requests = await mockOpenRouter(page, (n) =>
    n === 1
      ? { status: 402, text: 'Insufficient credits', gate }
      : { text: 'Later' },
  )
  await open(page, seed())

  await composer(page).fill('first question')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect.poll(() => requests.length).toBe(1)
  await composer(page).fill('queued question')
  await page.getByRole('button', { name: 'Queue', exact: true }).click()
  release()

  await expect(page.getByRole('alert')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText('Next: queued question')).toBeVisible()
  expect(requests).toHaveLength(1)

  await page.getByRole('button', { name: 'Send queued message now' }).click()
  await expect(page.getByText('Later')).toBeVisible({ timeout: 20_000 })
  expect(userTexts(requests[1])).toContain('queued question')
})

test('Continue extends a length-capped reply and survives deleting the continuation', async ({
  page,
}) => {
  const requests = await mockOpenRouter(page, (n) =>
    n === 1
      ? { text: 'Part one', finish: 'length' }
      : { text: 'Part two', finish: 'stop' },
  )
  await open(page, seed())
  page.on('dialog', (d) => void d.accept())

  await composer(page).fill('write a lot')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  const cont = page.getByRole('button', {
    name: 'Continue this truncated response',
  })
  await expect(cont).toBeVisible({ timeout: 20_000 })
  await cont.click()
  await expect(page.getByText('Part two')).toBeVisible({ timeout: 20_000 })
  expect(userTexts(requests[1])).toContain(CONTINUE_PROMPT)
  await expect(page.getByText(CONTINUE_PROMPT)).toHaveCount(0)
  await expect(page.getByTestId('continue-notice')).toHaveCount(1)
  await expect(cont).toHaveCount(0)

  // Deleting the continuation takes its hidden prompt along.
  await page
    .getByRole('article')
    .filter({ hasText: 'Part two' })
    .getByRole('button', { name: 'Delete this message' })
    .click()
  await expect(page.getByText('Part two')).toHaveCount(0)
  await expect(page.getByTestId('continue-notice')).toHaveCount(0)
  await expect(cont).toBeVisible()
})

test('deleting a user message removes its reply and stays deleted after reload', async ({
  page,
}) => {
  await mockOpenRouter(page, () => ({}))
  await open(page, seed())
  await expect(page.getByText('hello there')).toBeVisible()

  let asked = ''
  page.once('dialog', (d) => {
    asked = d.message()
    void d.dismiss()
  })
  const del = page
    .getByRole('article')
    .filter({ hasText: 'hello there' })
    .getByRole('button', { name: 'Delete this message' })
  await del.click()
  expect(asked).toContain('and its reply')
  await expect(page.getByText('hello there')).toBeVisible()

  page.once('dialog', (d) => void d.accept())
  await del.click()
  await expect(page.getByText('hello there')).toHaveCount(0)
  await expect(page.getByText('quick brown fox')).toHaveCount(0)

  await page.waitForTimeout(600) // debounced save
  await page.reload()
  await expect(page.getByRole('log', { name: 'Conversation' })).toBeVisible()
  await expect(page.getByText('quick brown fox')).toHaveCount(0)
})

test('a deleted chat can be undone, or restored from the trash after reload', async ({
  page,
}) => {
  await mockOpenRouter(page, () => ({}))
  await open(page, seed(['Alpha', 'Beta', 'Gamma']))
  const nav = page.getByRole('navigation', { name: 'Conversations' })
  const rows = () => nav.getByRole('button', { name: /^Delete chat: / })
  const remove = async (title: string) => {
    await nav.getByRole('button', { name: `Delete chat: ${title}` }).click()
    await nav.getByRole('button', { name: `Confirm delete: ${title}` }).click()
  }

  await remove('Beta')
  await expect(rows()).toHaveCount(2)
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(rows()).toHaveCount(3)
  // Back in its old place, with its messages.
  await expect(rows().nth(1)).toHaveAccessibleName('Delete chat: Beta')
  await expect(page.getByText('quick brown fox')).toBeVisible()

  await remove('Beta')
  await remove('Gamma')
  await expect(rows()).toHaveCount(1)
  await page.waitForTimeout(600) // debounced save
  await page.reload()
  await expect(page.getByRole('log', { name: 'Conversation' })).toBeVisible()
  await expect(rows()).toHaveCount(1)

  await page.getByText('Export / import').click()
  await page.getByRole('button', { name: 'Recently deleted…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Recently deleted' })
  await expect(dialog.getByRole('listitem')).toHaveCount(2)
  await dialog
    .getByRole('listitem')
    .filter({ hasText: 'Gamma' })
    .getByRole('button', { name: 'Delete forever' })
    .click()
  await expect(dialog.getByRole('listitem')).toHaveCount(1)
  await dialog.getByRole('button', { name: 'Restore' }).click()
  await expect(dialog).toBeHidden()
  await expect(rows()).toHaveCount(2)
  await expect(page.getByText('quick brown fox')).toBeVisible()

  // Both the restore and the permanent delete were written to storage.
  await page.waitForTimeout(600)
  await page.reload()
  await expect(rows()).toHaveCount(2)
  await page.getByText('Export / import').click()
  await page.getByRole('button', { name: 'Recently deleted…' }).click()
  await expect(page.getByText('No deleted chats')).toBeVisible()
})

test('Retry waits out a rate limit, unless the model is changed', async ({
  page,
}) => {
  const requests = await mockOpenRouter(page, (n) =>
    n === 1
      ? { status: 429, text: 'Rate limit exceeded, retry after 30' }
      : { text: 'Recovered' },
  )
  await open(page, seed())

  await composer(page).fill('hi')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  const alert = page.getByRole('alert')
  await expect(alert).toContainText('Rate limited', { timeout: 20_000 })
  const retry = alert.getByRole('button', { name: /^Retry/ })
  await expect(retry).toHaveText(/Retry in \d+s/)
  await expect(retry).toBeDisabled()

  await page.getByRole('combobox', { name: 'Model' }).selectOption({
    label: 'Other Model (e2e/other:free)',
  })
  await expect(retry).toHaveText('Retry')
  await retry.click()
  await expect(page.getByText('Recovered')).toBeVisible({ timeout: 20_000 })
  expect(requests[1].model).toBe(OTHER_MODEL)
})
