import { expect, test } from '@playwright/test'
import type { BrowserContext, Page, Route } from '@playwright/test'

const MODEL = 'e2e/tools:free'
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': '*',
}
const PROMPT = 'Describe what to build…'

type ChatBody = { messages?: { role: string; content?: unknown }[] }
type ErrorReply = {
  status: number
  message: string
  headers?: Record<string, string>
}
type Step = string | ErrorReply | 'abort'

const chunk = (delta: object, finish: string | null = null) =>
  `data: ${JSON.stringify({
    id: 'gen-e2e',
    object: 'chat.completion.chunk',
    created: 1,
    model: MODEL,
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`

const sseText = (text: string) =>
  chunk({ role: 'assistant', content: text }) +
  chunk({}, 'stop') +
  'data: [DONE]\n\n'

const sseTools = (calls: { name: string; args?: object }[]) =>
  chunk({
    role: 'assistant',
    tool_calls: calls.map((c, i) => ({
      index: i,
      id: `call_${i}_${c.name}`,
      type: 'function',
      function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) },
    })),
  }) +
  chunk({}, 'tool_calls') +
  'data: [DONE]\n\n'

const COUNTER = `const app = document.querySelector('#app')
let n = 0
const out = document.createElement('output')
const mk = (t, d) => { const b = document.createElement('button'); b.textContent = t; b.onclick = () => { n += d; out.textContent = String(n) }; return b }
out.textContent = '0'
app.append(mk('-', -1), out, mk('+', 1))
`
const writeCounter = sseTools([
  { name: 'write_file', args: { path: 'main.js', content: COUNTER } },
])

/** Mocks OpenRouter. Steps answer chat requests in order; the last repeats. */
async function mockOpenRouter(page: Page, steps: Step[], delay = 0) {
  const requests: ChatBody[] = []
  await page.route('https://openrouter.ai/api/v1/**', async (route: Route) => {
    const req = route.request()
    if (req.method() === 'OPTIONS')
      return route.fulfill({ status: 204, headers: CORS })
    const url = req.url()
    if (url.includes('/models')) {
      return route.fulfill({
        status: 200,
        headers: { ...CORS, 'content-type': 'application/json' },
        body: JSON.stringify({
          data: [
            {
              id: MODEL,
              name: 'E2E Tools',
              context_length: 100000,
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
    if (!url.includes('/chat/completions'))
      return route.fulfill({ status: 404, headers: CORS, body: '{}' })
    requests.push(JSON.parse(req.postData() ?? '{}') as ChatBody)
    const step = steps[Math.min(requests.length - 1, steps.length - 1)]
    if (delay) await new Promise((r) => setTimeout(r, delay))
    if (step === 'abort') return route.abort('failed')
    if (typeof step === 'string') {
      return route
        .fulfill({
          status: 200,
          headers: { ...CORS, 'content-type': 'text/event-stream' },
          body: step,
        })
        .catch(() => {})
    }
    return route
      .fulfill({
        status: step.status,
        headers: {
          ...CORS,
          'content-type': 'application/json',
          ...step.headers,
        },
        body: JSON.stringify({
          error: { message: step.message, code: step.status },
        }),
      })
      .catch(() => {})
  })
  return requests
}

async function seed(context: BrowserContext, key = true) {
  await context.addInitScript(
    ([withKey, model]) => {
      if (window !== window.top) return
      if (sessionStorage.getItem('e2e-seeded')) return
      sessionStorage.setItem('e2e-seeded', '1')
      if (withKey)
        sessionStorage.setItem(
          'solid-free-chat-openrouter-api-key',
          'sk-or-e2e-fake',
        )
      localStorage.setItem('tour-seen-v1', '1')
      localStorage.setItem(
        'solid-free-chat-tool-model',
        JSON.stringify({ providerId: 'openrouter', modelId: model }),
      )
    },
    [key, MODEL] as const,
  )
}

const preview = (page: Page) => page.frameLocator('iframe[title="Preview"]')
const editor = (page: Page) => page.getByRole('textbox', { name: /^Editor/ })
const notice = (page: Page) => page.getByRole('main').getByRole('status')
const send = (page: Page) => page.getByRole('button', { name: 'Send' })

async function openDev(
  page: Page,
  {
    steps = [sseText('Done.')] as Step[],
    key = true,
    delay = 0,
    hash = '',
  } = {},
) {
  await seed(page.context(), key)
  const requests = await mockOpenRouter(page, steps, delay)
  await page.goto(`/dev${hash}`)
  await expect(preview(page).locator('#app')).toBeAttached({ timeout: 30_000 })
  // The agent box is ready once the tool model has been read back.
  await expect(page.getByPlaceholder(PROMPT)).toBeEditable()
  return requests
}

const overflow = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  )

test('has a page title and a header whose buttons stay reachable', async ({
  page,
}) => {
  await openDev(page)
  await expect(page).toHaveTitle('Dev workspace · Solid Free Chat')
  // These used to slide under the preview pane, where clicks never arrived.
  await page.getByRole('button', { name: 'Save' }).click({ trial: true })
  await page.getByRole('button', { name: 'Share' }).click({ trial: true })
  for (const width of [390, 768]) {
    await page.setViewportSize({ width, height: 780 })
    expect(await overflow(page)).toBeLessThanOrEqual(0)
    await page.getByRole('button', { name: 'Share' }).click({ trial: true })
  }
})

test('without a key it says how to add one and Send is off', async ({
  page,
}) => {
  await openDev(page, { key: false })
  await expect(page.getByTestId('api-key-notice')).toContainText(
    'Add an API key to build with the coding agent',
  )
  await page.getByPlaceholder(PROMPT).fill('Build a counter')
  await expect(send(page)).toBeDisabled()
  await expect(send(page)).toHaveAttribute('title', 'Add an API key first')
})

test('Ctrl+Enter runs the agent, shows progress, rebuilds and keeps context', async ({
  page,
}) => {
  // The agent writes a file but never calls build: the page must rebuild itself.
  const requests = await openDev(page, {
    steps: [writeCounter, sseText('Built a counter.')],
    delay: 600,
  })
  await expect(page.getByTestId('api-key-notice')).toHaveCount(0)
  await page.getByPlaceholder(PROMPT).fill('Build a counter')
  await page.keyboard.press('Control+Enter')
  await expect(page.getByTestId('dev-status')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible()
  await expect(notice(page)).toContainText('Done — wrote main.js', {
    timeout: 30_000,
  })
  await expect(page.getByRole('group', { name: 'Agent reply' })).toHaveText(
    'Built a counter.',
  )
  await expect(page.getByPlaceholder(PROMPT)).toHaveValue('')
  await preview(page).getByRole('button', { name: '+' }).click()
  await expect(preview(page).locator('output')).toHaveText('1')

  // Undo puts the starter file back; the History entry names the request.
  await page.getByRole('tab', { name: 'History' }).click()
  await expect(
    page.getByRole('button', {
      name: 'Restore files from Before: Build a counter',
    }),
  ).toBeVisible()

  const first = requests.length
  await page.getByPlaceholder(PROMPT).fill('Make the buttons bigger')
  await page.keyboard.press('Control+Enter')
  await expect.poll(() => requests.length).toBeGreaterThan(first)
  const followUp = JSON.stringify(requests[first].messages)
  expect(followUp).toContain('Build a counter')
  expect(followUp).toContain('Built a counter.')
  expect(followUp).toContain('Make the buttons bigger')
  expect(followUp).toContain('Files in the workspace right now')

  await expect(send(page)).toBeVisible({ timeout: 30_000 })
  // The follow-up rewrote the same content, so only the first run can be undone.
  await expect(page.getByRole('group', { name: 'Agent reply' })).toBeVisible()
  await page.getByRole('button', { name: 'Undo' }).click()
  // The reply described files that Undo just took away, so it goes too.
  await expect(page.getByRole('group', { name: 'Agent reply' })).toHaveCount(0)
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/dev-32-reply-cleared-after-undo.png`,
    })
  await expect(notice(page)).toContainText('Undone')
  await expect(page.getByRole('button', { name: 'Undo' })).toBeDisabled()
  await expect(preview(page).locator('output')).toHaveCount(0)
})

test('Stop says what happened and gives the request back', async ({ page }) => {
  await openDev(page, { steps: [writeCounter], delay: 5_000 })
  await page.getByPlaceholder(PROMPT).fill('Build a counter')
  await send(page).click()
  await page.getByRole('button', { name: 'Stop' }).click()
  await expect(notice(page)).toContainText('Stopped. No files were changed.')
  await expect(page.getByPlaceholder(PROMPT)).toHaveValue('Build a counter')
  // Nothing changed, so there is nothing to undo.
  await expect(page.getByRole('button', { name: 'Undo' })).toBeDisabled()
})

const failures: [string, Step, RegExp][] = [
  [
    'a rejected key',
    { status: 401, message: 'No auth credentials found' },
    /rejected your API key\. Reconnect OpenRouter on the Chat page/,
  ],
  [
    'a rate limit',
    {
      status: 429,
      message: 'Rate limit exceeded: free-models-per-min. ',
      headers: { 'retry-after': '30' },
    },
    /(Too many requests|Rate limit|rate limit|busy)/,
  ],
  [
    'a network failure',
    'abort',
    /Could not reach OpenRouter\. Check your connection/,
  ],
  [
    'a model without tools',
    {
      status: 404,
      message:
        'No endpoints found that support tool use. To learn more about provider routing, visit: https://openrouter.ai/docs/provider-routing',
    },
    /This model can't use tools, so it can't edit files\. Pick another model/,
  ],
]

for (const [name, step, message] of failures) {
  test(`explains ${name} in plain words`, async ({ page }) => {
    await openDev(page, { steps: [step] })
    await page.getByPlaceholder(PROMPT).fill('Build a counter')
    await send(page).click()
    const alert = page.getByRole('main').getByRole('alert')
    await expect(alert).toContainText(message, { timeout: 60_000 })
    await expect(alert).not.toContainText('openrouter.ai/docs')
    await expect(page.getByPlaceholder(PROMPT)).toHaveValue('Build a counter')
    // A failed run that changed nothing leaves no History entry behind.
    await expect(page.getByRole('button', { name: 'Undo' })).toBeDisabled()
  })
}

test('the typed request and file edits survive a reload and navigation', async ({
  page,
}) => {
  await openDev(page)
  await page.getByPlaceholder(PROMPT).fill('My half-typed idea')
  await editor(page).fill(
    "document.querySelector('#app').textContent = 'My unsaved edit'\n",
  )
  await expect(preview(page).locator('#app')).toHaveText('My unsaved edit')
  await page.reload()
  await expect(preview(page).locator('#app')).toHaveText('My unsaved edit', {
    timeout: 30_000,
  })
  await expect(page.getByPlaceholder(PROMPT)).toHaveValue('My half-typed idea')

  await page.getByPlaceholder(PROMPT).fill('Changed my mind')
  await page.goto('/about')
  await page.goto('/dev')
  await expect(page.getByPlaceholder(PROMPT)).toHaveValue('Changed my mind', {
    timeout: 30_000,
  })
  await expect(editor(page)).toHaveValue(/My unsaved edit/)
})

test('Tab indents in the editor; Escape then Tab leaves it', async ({
  page,
}) => {
  await openDev(page)
  await expect(editor(page)).toHaveAccessibleName('Editor: main.js')
  await editor(page).fill('')
  await editor(page).press('Tab')
  await page.keyboard.type('x')
  await expect(editor(page)).toHaveValue('  x')
  await expect(editor(page)).toBeFocused()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Tab')
  await expect(editor(page)).not.toBeFocused()
})

test('file names are checked in place; delete can be undone', async ({
  page,
}) => {
  await openDev(page)
  await page.getByRole('button', { name: 'Add file' }).click()
  const name = page.getByLabel('New file name')
  await expect(name).toBeFocused()
  await name.fill('../../etc/passwd')
  await name.press('Enter')
  await expect(page.getByRole('main').getByRole('alert')).toContainText(
    'Use a simple path like src/util.js',
  )
  await name.fill('main.js')
  await name.press('Enter')
  await expect(page.getByRole('main').getByRole('alert')).toContainText(
    'main.js already exists.',
  )
  await name.fill('src/util.js')
  await name.press('Enter')
  await expect(notice(page)).toContainText('Added src/util.js.')
  await expect(editor(page)).toHaveAccessibleName('Editor: src/util.js')
  await expect(editor(page)).toBeFocused()

  await page.getByRole('button', { name: 'Rename src/util.js' }).click()
  const rename = page.getByLabel('New name for src/util.js')
  await rename.fill('index.html')
  await rename.press('Enter')
  await expect(page.getByRole('main').getByRole('alert')).toContainText(
    'index.html already exists.',
  )
  await rename.fill('src/helpers.js')
  await rename.press('Enter')
  await expect(notice(page)).toContainText(
    'Renamed src/util.js to src/helpers.js.',
  )

  await page.getByRole('button', { name: 'Delete src/helpers.js' }).click()
  await expect(notice(page)).toContainText('Deleted src/helpers.js. Undo')
  const row = page.getByRole('button', { name: /^src\/helpers\.js/ })
  await expect(row).toHaveCount(0)
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(row).toHaveCount(1)
})

test('loading a template says so and Undo brings the edits back', async ({
  page,
}) => {
  await openDev(page)
  await editor(page).fill(
    "document.querySelector('#app').textContent = 'An hour of work'\n",
  )
  await page.getByLabel('Template').selectOption('todo')
  await expect(notice(page)).toContainText(
    'Loaded the Todo list template. Your previous files are in History',
  )
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(editor(page)).toHaveValue(/An hour of work/)
})

test('Save asks for a name in the page, warns before replacing, and survives a reload', async ({
  page,
}) => {
  await openDev(page)
  // No browser prompt/confirm boxes: any that appear fail the test.
  const native: string[] = []
  page.on('dialog', (d) => {
    native.push(d.message())
    void d.dismiss()
  })
  const dialog = page.getByRole('dialog', { name: 'Save workspace' })
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog).toBeVisible()
  const name = dialog.getByLabel('Workspace name')
  await expect(name).toBeFocused()
  await expect(
    dialog.getByRole('button', { name: 'Save workspace' }),
  ).toBeDisabled()
  await name.fill('My project')
  await name.press('Enter')
  await expect(dialog).toBeHidden()
  await expect(notice(page)).toContainText('Saved as "My project"')

  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(name).toHaveValue('My project')
  await expect(dialog).toContainText('Saving replaces it.')
  if (process.env.EVIDENCE_DIR) {
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/dev-30-save-dialog.png`,
    })
  }
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await dialog.getByRole('button', { name: 'Replace' }).click()
  await expect(dialog).toBeHidden()

  await page.getByLabel('Delete saved workspace').selectOption('My project')
  const del = page.getByRole('dialog', { name: 'Delete saved workspace?' })
  await expect(del).toContainText('My project')
  await del.getByRole('button', { name: 'Cancel' }).click()
  await expect(del).toBeHidden()
  expect(native).toEqual([])
  await page.reload()
  await expect(
    page
      .getByLabel('Load workspace')
      .locator('option', { hasText: 'My project' }),
  ).toBeAttached({ timeout: 30_000 })
})

test('a share link opens as your own copy and edits to it stick', async ({
  page,
  context,
  browser,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await openDev(page)
  await editor(page).fill(
    "document.querySelector('#app').textContent = 'Shared hello'\n",
  )
  await expect(preview(page).locator('#app')).toHaveText('Shared hello')
  await page.getByRole('button', { name: 'Share' }).click()
  await expect(notice(page)).toContainText('Share link copied.')
  const url = await page.evaluate(() => navigator.clipboard.readText())
  expect(url).toContain('/dev#w1.')

  const other = await browser.newContext()
  const p2 = await other.newPage()
  await openDev(p2, { hash: new URL(url).hash })
  await expect(preview(p2).locator('#app')).toHaveText('Shared hello')
  await expect(notice(p2)).toContainText('Opened the shared project.')
  // The link's data is gone from the address bar, so a reload keeps new edits.
  expect(await p2.evaluate(() => location.hash)).toBe('')
  await expect(editor(p2)).toHaveAccessibleName('Editor: main.js')
  await editor(p2).fill(
    "document.querySelector('#app').textContent = 'My remix'\n",
  )
  await expect(preview(p2).locator('#app')).toHaveText('My remix')
  await p2.reload()
  await expect(preview(p2).locator('#app')).toHaveText('My remix', {
    timeout: 30_000,
  })

  // Opening the link again must not silently drop the remix.
  await p2.goto(url)
  await p2.reload()
  await expect(preview(p2).locator('#app')).toHaveText('Shared hello', {
    timeout: 30_000,
  })
  await expect(notice(p2)).toContainText(
    'Your earlier work was saved as "Backup',
  )
  await expect(
    p2.getByLabel('Load workspace').locator('option', { hasText: 'Backup' }),
  ).toBeAttached()
  await other.close()
})

test('a broken share link and a blocked clipboard are both explained', async ({
  page,
}) => {
  await openDev(page, { hash: '#w1.not-a-real-link' })
  await expect(notice(page)).toContainText(
    'That share link is broken or incomplete',
  )
  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error('denied'))
  })
  await page.getByRole('button', { name: 'Share' }).click()
  await expect(notice(page)).toContainText('copy the link below')
  const link = page.getByRole('textbox', { name: 'Share link' })
  await expect(link).toHaveValue(/\/dev#w1\./)
  await expect(link).toBeFocused()
})

test('a build error is flagged on the preview; console output is readable', async ({
  page,
}) => {
  await openDev(page)
  await editor(page).fill(
    "console.log({ a: 1, list: [1, 2] })\nPromise.reject(new Error('async boom'))\n",
  )
  const panel = page.getByRole('tabpanel')
  await expect(panel).toContainText('{"a":1,"list":[1,2]}')
  await expect(panel).toContainText(
    'Unhandled promise rejection: Error: async boom',
  )
  await expect(page.getByRole('tab', { name: /Console/ })).toContainText('1')
  await page.getByRole('button', { name: 'Clear' }).click()
  await expect(panel).toContainText('Messages and errors from the preview')

  await editor(page).fill('const x = ;\n')
  const banner = page.getByTestId('dev-build-banner')
  await expect(banner).toContainText(
    'Build failed. The preview shows the last version that worked.',
  )
  await expect(banner).toContainText('main.js line 1:')
  await expect(panel).toContainText('main.js line 1:')
  await expect(panel).not.toContainText('ws:')
  await editor(page).fill("console.log('fixed')\n")
  await expect(banner).toHaveCount(0)
})

test('Open in new tab keeps the project away from the app storage', async ({
  page,
  context,
}) => {
  await openDev(page)
  await editor(page).fill(
    "let seen = 'blocked'\ntry { seen = 'LEAK ' + Object.keys(localStorage).join(',') } catch (e) { seen = 'blocked: ' + e.name }\ndocument.querySelector('#app').textContent = seen\n",
  )
  await expect(preview(page).locator('#app')).toHaveText(/^blocked/)
  const [tab] = await Promise.all([
    context.waitForEvent('page'),
    page.getByRole('button', { name: 'Open in new tab' }).click(),
  ])
  await expect(tab.frameLocator('iframe').locator('#app')).toHaveText(
    /^blocked/,
  )
  expect(await tab.locator('body').innerText()).not.toContain('LEAK')
})

test('full screen exits with Escape from inside the preview; sizes and splitter work', async ({
  page,
}) => {
  await openDev(page)
  await page.getByRole('button', { name: 'Tablet' }).click()
  const width = await page
    .locator('iframe[title="Preview"]')
    .evaluate((f) => f.getBoundingClientRect().width)
  expect(Math.round(width)).toBe(768)
  expect(await overflow(page)).toBeLessThanOrEqual(0)
  await page.getByRole('button', { name: 'Full', exact: true }).click()

  const splitter = page.getByRole('separator', { name: 'Resize panels' })
  await expect(splitter).toHaveAttribute('aria-valuenow', '50')
  await splitter.focus()
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  await expect(splitter).toHaveAttribute('aria-valuenow', '46')
  await page.reload()
  await expect(splitter).toHaveAttribute('aria-valuenow', '46', {
    timeout: 30_000,
  })
  await expect(preview(page).locator('#app')).toBeAttached()

  await page.getByRole('button', { name: 'Full screen' }).click()
  const exit = page.getByRole('button', { name: 'Exit full screen' })
  await expect(exit).toBeFocused()
  await preview(page).locator('body').click()
  await page.keyboard.press('Escape')
  await expect(exit).toHaveCount(0)
})

test('a very long reply and many files do not widen the phone page', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 780 })
  const many = Array.from({ length: 30 }, (_, i) => ({
    name: 'write_file',
    args: {
      path: `src/components/very-long-component-file-name-${i}.js`,
      content: `export const v${i} = ${i}\n`,
    },
  }))
  await openDev(page, {
    steps: [sseTools(many), sseText(`Here: ${'A'.repeat(600)}`)],
  })
  await page.getByPlaceholder(PROMPT).fill('x'.repeat(300))
  await send(page).click()
  await expect(notice(page)).toContainText('Done — wrote', { timeout: 30_000 })
  await expect(notice(page)).toContainText('more')
  expect(await overflow(page)).toBeLessThanOrEqual(0)
  const rename = page.getByRole('button', { name: /^Rename / }).first()
  const box = await rename.boundingBox()
  expect(box?.width).toBeGreaterThanOrEqual(24)
  expect(box?.height).toBeGreaterThanOrEqual(24)
})

const sseEmpty =
  chunk({ role: 'assistant', content: '' }) +
  chunk({}, 'stop') +
  'data: [DONE]\n\n'

// What a provider sends when the model is overloaded after it already
// answered 200: an error inside the stream, which no HTTP retry can see.
const sseBusy =
  `data: ${JSON.stringify({
    id: 'gen-e2e',
    object: 'chat.completion.chunk',
    created: 1,
    model: MODEL,
    error: { code: 503, message: 'The model is overloaded. Please try later.' },
    choices: [{ index: 0, delta: { content: '' }, finish_reason: 'error' }],
  })}\n\n` + 'data: [DONE]\n\n'

test('a model that answers with nothing is asked once more before giving up', async ({
  page,
}) => {
  const requests = await openDev(page, {
    steps: [sseEmpty, writeCounter, sseText('Built a counter.')],
  })
  await page.getByPlaceholder(PROMPT).fill('Build a counter')
  await page.keyboard.press('Control+Enter')
  await expect(notice(page)).toContainText('Done — wrote main.js', {
    timeout: 30_000,
  })
  expect(requests.length).toBe(3)
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/dev-33-empty-answer-asked-again.png`,
    })
})

test('a model that keeps answering with nothing gets a plain explanation', async ({
  page,
}) => {
  const requests = await openDev(page, { steps: [sseEmpty] })
  await page.getByPlaceholder(PROMPT).fill('Build a counter')
  await page.keyboard.press('Control+Enter')
  await expect(notice(page)).toContainText(
    'The agent finished without changing any files or replying',
    { timeout: 30_000 },
  )
  expect(requests.length).toBe(2)
})

test('a busy reply inside a successful response is waited out and retried', async ({
  page,
}) => {
  const requests = await openDev(page, {
    steps: [sseBusy, writeCounter, sseText('Built a counter.')],
  })
  await page.getByPlaceholder(PROMPT).fill('Build a counter')
  await page.keyboard.press('Control+Enter')
  await expect(page.getByTestId('dev-status')).toContainText(
    'Model busy, retrying in',
  )
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/dev-34-busy-in-stream-waiting.png`,
    })
  await expect(notice(page)).toContainText('Done — wrote main.js', {
    timeout: 30_000,
  })
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(requests.length).toBe(3)
})

const sseBrokenOff =
  chunk({ role: 'assistant', content: 'Now adding the styles' }) +
  // The shape OpenRouter documents for an error part-way through a stream.
  `data: ${JSON.stringify({
    id: 'gen-e2e',
    object: 'chat.completion.chunk',
    created: 1,
    model: MODEL,
    error: { code: 503, message: 'The model is overloaded. Please try later.' },
    choices: [{ index: 0, delta: { content: '' }, finish_reason: 'error' }],
  })}\n\n` +
  'data: [DONE]\n\n'

test('a run cut off by a busy model after a file was written carries on by itself', async ({
  page,
}) => {
  const requests = await openDev(page, {
    steps: [writeCounter, sseBrokenOff, sseText('Finished the counter.')],
  })
  await page.getByPlaceholder(PROMPT).fill('Build a counter')
  await page.keyboard.press('Control+Enter')
  await expect(page.getByTestId('dev-status')).toContainText(
    'Model busy, continuing in',
    { timeout: 15_000 },
  )
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/dev-36-cut-off-run-continuing.png`,
    })
  await expect(notice(page)).toContainText('Done — wrote main.js', {
    timeout: 30_000,
  })
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(requests.length).toBe(3)
  // The follow-up tells the model it was interrupted and to read the files.
  expect(JSON.stringify(requests[2])).toContain('cut off part-way')
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/dev-36-cut-off-run-finished.png`,
    })
})

test('a run that keeps being cut off stops with the files kept', async ({
  page,
}) => {
  const requests = await openDev(page, { steps: [writeCounter, sseBrokenOff] })
  await page.getByPlaceholder(PROMPT).fill('Build a counter')
  await page.keyboard.press('Control+Enter')
  await expect(page.getByRole('alert')).toContainText(
    'The files it already changed are kept',
    { timeout: 45_000 },
  )
  // First run (2 requests), then two continues that each ask a few times.
  expect(requests.length).toBeGreaterThanOrEqual(4)
  await expect(page.getByRole('alert')).toContainText('busy right now')
})

test('a model that goes quiet mid-run is given up on, with the files kept', async ({
  page,
}) => {
  await page.clock.install()
  await openDev(page, { steps: [writeCounter] })
  let hung = 0
  await page.route('**/api/v1/chat/completions', (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    // The first request writes the files; after that the model never answers.
    if (hung++ === 0) return route.fallback()
    return new Promise<void>(() => {})
  })
  await page.getByPlaceholder(PROMPT).fill('Build a counter')
  await page.keyboard.press('Control+Enter')
  await expect.poll(() => hung, { timeout: 30_000 }).toBe(2)
  await expect(notice(page)).toContainText('Thinking…')
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/dev-38-model-goes-quiet.png`,
    })
  // Three silent minutes later the run is ended instead of counting up.
  await page.clock.fastForward('03:05')
  const alert = page.getByRole('alert')
  await expect(alert).toContainText('The model stopped responding', {
    timeout: 15_000,
  })
  await expect(alert).toContainText('The files it already changed are kept')
  await expect(preview(page).getByRole('button', { name: '+' })).toBeVisible()
  await expect(send(page)).toBeEnabled()
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/dev-38-quiet-run-ended.png`,
    })
})

test('a model that stays limited offers the Free Models Router, which does the run', async ({
  page,
}) => {
  await openDev(page)
  const asked: string[] = []
  let routerCalls = 0
  // Registered last, so it answers before the per-step mock.
  await page.route('**/api/v1/chat/completions', (route) => {
    const req = route.request()
    if (req.method() !== 'POST') return route.fallback()
    const model = String((req.postDataJSON() as { model?: string }).model)
    asked.push(model)
    if (model === 'openrouter/free')
      return route.fulfill({
        status: 200,
        headers: { ...CORS, 'content-type': 'text/event-stream' },
        body: routerCalls++ === 0 ? writeCounter : sseText('Built a counter.'),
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
  await page.getByPlaceholder(PROMPT).fill('Build a counter')
  await page.keyboard.press('Control+Enter')
  const offer = page.getByTestId('dev-try-router')
  await expect(offer).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('alert')).toBeVisible()
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/dev-37-busy-offers-router.png`,
    })
  await offer.click()
  await expect(notice(page)).toContainText('Done — wrote main.js', {
    timeout: 30_000,
  })
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(offer).toHaveCount(0)
  expect(asked[0]).toBe(MODEL)
  expect(asked.at(-1)).toBe('openrouter/free')
  // The switch sticks: the picker now shows the router.
  await expect(page.getByLabel('Model')).toHaveValue(/openrouter\/free/)
  await expect(preview(page).getByRole('button', { name: '+' })).toBeVisible()
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/dev-37-router-did-the-run.png`,
    })
})
