import { expect, test } from '@playwright/test'
import { openSeeded, seedChats } from './helpers'

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': '*',
}

test('model picker shows the saved model and filters a long list', async ({
  page,
}) => {
  await page.route('https://openrouter.ai/api/v1/**', async (route) => {
    if (route.request().method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: CORS })
    }
    if (!route.request().url().includes('/models')) {
      return route.fulfill({ status: 404, headers: CORS, body: '{}' })
    }
    return route.fulfill({
      status: 200,
      headers: { ...CORS, 'content-type': 'application/json' },
      body: JSON.stringify({
        data: Array.from({ length: 12 }, (_, i) => ({
          id: `e2e/m${i}:free`,
          name: i === 7 ? 'Zebra Seven' : `Model ${i}`,
          context_length: 1000,
          pricing: { prompt: '0', completion: '0' },
          architecture: {
            input_modalities: ['text'],
            output_modalities: ['text'],
          },
          supported_parameters: [],
        })),
      }),
    })
  })
  await openSeeded(page, {
    ...seedChats([{ id: 'c1', title: 'A' }]),
    selectedModel: 'e2e/m3:free',
  })

  const select = page.getByRole('combobox', { name: 'Model' })
  const options = select.locator('option')
  await expect(options).toHaveCount(13)
  // The list loads after the saved model is known; it must still be shown.
  await expect(select).toHaveValue('openrouter\ne2e/m3:free')

  // Filtering keeps the current model so the selection is not cleared.
  const filter = page.getByRole('searchbox', { name: 'Filter Model' })
  await filter.fill('zebra')
  await expect(options).toHaveText([
    'Model 3 (e2e/m3:free)',
    'Zebra Seven (e2e/m7:free)',
  ])
  await expect(select).toHaveValue('openrouter\ne2e/m3:free')

  await select.selectOption({ label: 'Zebra Seven (e2e/m7:free)' })
  await filter.fill('no such model')
  await expect(options).toHaveText(['Zebra Seven (e2e/m7:free)'])
  await filter.fill('')
  await expect(options).toHaveCount(13)
  await expect(select).toHaveValue('openrouter\ne2e/m7:free')
})
