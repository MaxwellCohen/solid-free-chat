import { gzipSync } from 'node:zlib'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { openSeeded, seedChats } from './helpers'

type Msg = {
  id: string
  role: string
  parts: { type: string; content: string }[]
  bookmarked?: boolean
  createdAt?: string
}

/** Three chats; c2 is the longest and c1/c2 hold bookmarked messages. */
function seed(bookmarks = 5) {
  const state = seedChats([
    { id: 'c1', title: 'First chat' },
    { id: 'c2', title: 'Trip to Lisbon' },
    { id: 'c3', title: 'Third chat' },
  ])
  const byId = state.messagesByConversationId as Record<string, Msg[]>
  byId.c2 = Array.from({ length: 8 }, (_, i) => ({
    id: `c2-m${i}`,
    role: i % 2 ? 'assistant' : 'user',
    parts: [
      {
        type: 'text',
        content:
          i === 1
            ? Array.from(
                { length: 30 },
                (_x, n) => `Lisbon paragraph ${n + 1} about trams.`,
              ).join('\n\n')
            : `Lisbon note ${i}`,
      },
    ],
    createdAt: new Date(Date.now() - (10 - i) * 60_000).toISOString(),
    bookmarked: i < bookmarks - 1,
  }))
  if (bookmarks > 0) byId.c1[1].bookmarked = true
  return state
}

const cards = (page: Page) => page.getByTestId('saved-message')

test('saved: count, filter, show more, remove with undo', async ({ page }) => {
  await openSeeded(page, seed(5))
  await page.goto('/saved')
  await expect(page).toHaveTitle('Saved · Solid Free Chat')
  await expect(cards(page)).toHaveCount(5)
  await expect(page.getByTestId('saved-count')).toHaveText('5 saved')

  const filter = page.getByLabel('Filter saved messages')
  await filter.fill('quick fox')
  await expect(cards(page)).toHaveCount(1)
  await expect(page.getByTestId('saved-count')).toHaveText('1 of 5 saved')
  await filter.fill('lisbon')
  await expect(cards(page)).toHaveCount(4)
  await filter.fill('no such words')
  await expect(page.getByText(/No saved message matches/)).toBeVisible()
  await page.getByRole('button', { name: 'Clear filter' }).click()
  await expect(cards(page)).toHaveCount(5)

  // The long message is folded, not put in an inner scroll box.
  const more = page.getByRole('button', { name: 'Show more' })
  await expect(more).toHaveCount(1)
  const last = page.getByText('Lisbon paragraph 30 about trams.')
  const body = page.getByTestId('saved-body').filter({ has: last })
  const folded = (await body.boundingBox())!.height
  expect(folded).toBeLessThanOrEqual(288)
  await more.click()
  expect((await body.boundingBox())!.height).toBeGreaterThan(folded)
  await expect(page.getByRole('button', { name: 'Show less' })).toHaveAttribute(
    'aria-expanded',
    'true',
  )

  await cards(page)
    .first()
    .getByRole('button', { name: /Remove/ })
    .click()
  await expect(cards(page)).toHaveCount(4)
  const toast = page.getByTestId('undo-toast')
  await expect(toast).toContainText('Removed from Saved.')
  await toast.getByRole('button', { name: 'Undo' }).click()
  await expect(cards(page)).toHaveCount(5)
  await expect(toast).toBeHidden()
})

test('saved: empty state points to the chat', async ({ page }) => {
  await openSeeded(page, seed(0))
  await page.goto('/saved')
  await expect(page.getByText(/Nothing saved yet/)).toBeVisible()
  await expect(page.getByLabel('Filter saved messages')).toHaveCount(0)
})

test('insights: title, extra tile, longest chat opens in chat', async ({
  page,
}) => {
  await openSeeded(page, seed(0))
  await page.goto('/insights')
  await expect(page).toHaveTitle('Insights · Solid Free Chat')
  await expect(page.getByText('Busiest day')).toBeVisible()
  await expect(page.getByText('Messages', { exact: true })).toBeVisible()
  // 2 + 8 + 2 messages.
  await expect(
    page
      .locator('dl > div')
      .filter({ has: page.getByText('Messages', { exact: true }) })
      .locator('dd'),
  ).toHaveText('12')
  await expect(page.locator('dl > div')).toHaveCount(8)

  await page.getByRole('button', { name: /Trip to Lisbon.*8 messages/ }).click()
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByText('Lisbon note 6')).toBeVisible()
})

function shareHash(chat: unknown) {
  return (
    '#v1.' + gzipSync(Buffer.from(JSON.stringify(chat))).toString('base64url')
  )
}

const shared = {
  v: 1,
  title: 'Week in Porto',
  model: 'e2e/model:free',
  messages: [
    {
      id: 'u1',
      role: 'user',
      parts: [{ type: 'text', content: 'Plan a week in Porto.' }],
    },
    {
      id: 'a1',
      role: 'assistant',
      parts: [{ type: 'text', content: 'Day one: walk along the Ribeira.' }],
    },
  ],
}

test('share: title names the chat and it can be continued', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('tour-seen-v1', '1'))
  await page.goto('/share' + shareHash(shared))
  await expect(
    page.getByRole('heading', { name: 'Week in Porto' }),
  ).toBeVisible()
  await expect(page).toHaveTitle(
    'Week in Porto · Shared chat · Solid Free Chat',
  )
  await expect(page.getByText('2 messages')).toBeVisible()

  await page.getByRole('button', { name: 'Continue this chat' }).click()
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByText('Day one: walk along the Ribeira.')).toBeVisible()
  // It is a real saved chat now.
  await page.reload()
  await expect(page.getByText('Day one: walk along the Ribeira.')).toBeVisible()
})

test('share: a cut-off link says what to do', async ({ page }) => {
  await page.goto('/share' + shareHash(shared).slice(0, 40))
  await expect(page.getByRole('alert')).toContainText(
    'This share link is invalid or incomplete.',
  )
  await expect(page.getByRole('alert')).toContainText('copy the link again')
  await expect(page.getByRole('link', { name: 'Back to chat' })).toBeVisible()
})

test('about: explains the app and links every page', async ({ page }) => {
  await page.goto('/about')
  await expect(page).toHaveTitle('About · Solid Free Chat')
  await expect(page.getByText('Where your data lives')).toBeVisible()
  const list = page.getByRole('region', { name: 'Pages' })
  for (const [name, href] of [
    ['Chat', '/'],
    ['Review', '/review'],
    ['Saved', '/saved'],
    ['Arena', '/arena'],
    ['Study', '/study'],
    ['Roundtable', '/roundtable'],
    ['Gallery', '/gallery'],
    ['Insights', '/insights'],
    ['Dev', '/dev'],
  ]) {
    await expect(
      list.getByRole('link', { name: new RegExp(`^${name}`) }),
    ).toHaveAttribute('href', href)
  }
  await list.getByRole('link', { name: /^Insights/ }).click()
  await expect(page.getByRole('heading', { name: 'Insights' })).toBeVisible()
})

test('phone: saved, insights, share and about do not overflow', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 780 })
  await openSeeded(page, seed(5))
  for (const path of [
    '/saved',
    '/insights',
    '/about',
    '/share' + shareHash(shared),
  ]) {
    await page.goto(path)
    await expect(page.locator('main h1').first()).toBeVisible()
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    )
    expect(overflow, path.slice(0, 12)).toBe(0)
  }
})

test('insights counts a change made on Chat a moment before', async ({
  page,
}) => {
  await openSeeded(page, seed(0))
  // Insights opened straight after a change on Chat shows that change.
  await page
    .getByRole('button', { name: 'Delete this message' })
    .first()
    .click()
  await page
    .getByRole('dialog', { name: 'Delete this message and its reply?' })
    .getByRole('button', { name: 'Delete', exact: true })
    .click()
  await page.getByRole('button', { name: 'More' }).click()
  await page.getByRole('link', { name: 'Insights' }).click()
  await expect(page).toHaveURL(/\/insights/)
  // 2 + 8 messages left of the 12.
  await expect(
    page
      .locator('dl > div')
      .filter({ has: page.getByText('Messages', { exact: true }) })
      .locator('dd'),
  ).toHaveText('10')
  if (process.env.EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR}/insights-03-fresh-after-delete.png`,
    })
})
