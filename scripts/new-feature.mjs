#!/usr/bin/env node
/**
 * Scaffolds a feature page that already follows docs/adding-a-feature.md:
 *
 *   npm run new:feature -- summarize "Summarize"
 *
 * Creates the route, its logic module, a unit test and an e2e spec. The page
 * works straight away (it sends your text to the chosen model and shows the
 * reply), so start by changing src/lib/<slug>.ts.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const [slug, titleArg] = process.argv.slice(2)

if (!slug || !/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(slug)) {
  console.error(
    'Usage: npm run new:feature -- <slug> ["Title"]\n' +
      '  <slug> is the URL path: lowercase letters, digits and dashes (e.g. summarize).',
  )
  process.exit(1)
}

const title =
  titleArg ??
  slug
    .split('-')
    .map((w, i) => (i === 0 ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ')
const pascal = slug
  .split('-')
  .map((w) => w[0].toUpperCase() + w.slice(1))
  .join('')
const camel = pascal[0].toLowerCase() + pascal.slice(1)
const str = (s) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`

const files = {
  [`src/lib/${slug}.ts`]: `/**
 * ${title}: everything that does not need a browser (prompts, parsing, the
 * saved draft). Keep it testable; the page in src/routes/${slug}.tsx only
 * wires it to the screen.
 */
import { createDraftStore } from './draft-store'

export type ${pascal}Draft = { input: string }

export const ${camel}Draft = createDraftStore<${pascal}Draft>(
  'solid-free-chat:${slug}-draft-v1',
  { input: '' },
)

export const ${camel}SystemPrompt =
  'You are a helpful assistant. Answer briefly and clearly.'

/** Turns the model reply into what the page shows. */
export function parse${pascal}Reply(raw: string): string {
  return raw.trim()
}
`,
  [`src/lib/${slug}.test.ts`]: `import { describe, expect, it } from 'vitest'

import { parse${pascal}Reply } from './${slug}'

describe('parse${pascal}Reply', () => {
  it('trims the reply', () => {
    expect(parse${pascal}Reply('  hello\\n')).toBe('hello')
  })
})
`,
  [`src/routes/${slug}.tsx`]: `import { createFileRoute } from '@tanstack/solid-router'
import { Show, createEffect, createSignal, onSettled } from 'solid-js'

import { ApiKeyNotice } from '../components/ApiKeyNotice'
import { ModelSelect } from '../components/ModelSelect'
import { hasApiKeyFor } from '../lib/connect-request'
import { createModelTask } from '../lib/create-model-task'
import { loadToolModelSelection } from '../lib/model-options'
import type { ModelSelection } from '../lib/model-options'
import { runModelText } from '../lib/model-run'
import {
  ${camel}Draft,
  ${camel}SystemPrompt,
  parse${pascal}Reply,
} from '../lib/${slug}'

export const Route = createFileRoute('/${slug}')({
  component: ${pascal},
  head: () => ({
    meta: [{ title: ${str(`${title} · Solid Free Chat`)} }],
  }),
})

function ${pascal}() {
  const [modelSel, setModelSel] = createSignal<ModelSelection>({
    providerId: 'openrouter',
    modelId: 'openrouter/free',
  })
  const [input, setInput] = createSignal('')
  const [result, setResult] = createSignal('')
  const [hasKey, setHasKey] = createSignal(true)
  const task = createModelTask()

  // Browser storage is read after hydration so server and client HTML match.
  onSettled(() => {
    const sel = loadToolModelSelection()
    setModelSel(sel)
    setHasKey(hasApiKeyFor(sel.providerId))
    setInput(${camel}Draft.load().input)
  })
  createEffect(modelSel, (sel) => {
    setHasKey(hasApiKeyFor(sel.providerId))
  })

  const updateInput = (value: string) => {
    setInput(value)
    ${camel}Draft.save({ input: value })
  }

  const blocked = () =>
    !hasKey()
      ? 'Add an API key to run.'
      : !input().trim()
        ? 'Enter some text to run.'
        : ''

  const run = async () => {
    if (blocked() || task.running()) return
    const target = modelSel()
    setResult('')
    const outcome = await task.run(target, ({ signal, onNote, stale }) =>
      runModelText({
        target,
        prompt: input(),
        systemPrompt: ${camel}SystemPrompt,
        signal,
        onNote,
        onText: (soFar) => {
          if (!stale()) setResult(soFar)
        },
      }),
    )
    if (outcome.status === 'done') {
      setResult(parse${pascal}Reply(outcome.value))
    }
  }

  return (
    <main class="mx-auto max-w-3xl px-4 py-8">
      <h1 class="mb-1 text-2xl font-semibold">${title}</h1>
      <p class="text-muted-foreground mb-6 text-sm">
        Describe what this page does in one sentence.
      </p>

      <Show when={!hasKey()}>
        <ApiKeyNotice action="use ${title}" />
      </Show>

      <div class="mb-3">
        <ModelSelect value={modelSel} onChange={setModelSel} />
      </div>

      <textarea
        aria-label="Your text"
        placeholder="Type or paste your text…"
        class="border-input bg-background mb-3 min-h-40 w-full rounded-lg border p-3 text-sm"
        value={input()}
        onInput={(e) => updateInput(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault()
            void run()
          }
        }}
      />

      <div class="flex flex-wrap items-center gap-3">
        <Show
          when={task.running()}
          fallback={
            <button
              type="button"
              class="bg-primary text-primary-foreground rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-50"
              disabled={!!blocked()}
              onClick={() => void run()}
            >
              Run
            </button>
          }
        >
          <button
            type="button"
            class="border-input rounded-lg border px-4 py-2 text-sm font-medium"
            onClick={task.stop}
          >
            Stop
          </button>
        </Show>
        <p class="text-muted-foreground text-sm" role="status">
          {task.running()
            ? task.note() || 'Working…'
            : blocked() || 'Ctrl/Cmd+Enter to run'}
        </p>
      </div>

      <Show when={task.error()}>
        <div
          class="border-destructive/40 bg-destructive/10 mt-4 flex flex-wrap items-center gap-3 rounded-lg border p-3 text-sm"
          role="alert"
        >
          <span class="min-w-0 flex-1">{task.error()}</span>
          <button
            type="button"
            class="border-input bg-background rounded-lg border px-3 py-1 font-medium"
            onClick={() => void run()}
          >
            Retry
          </button>
        </div>
      </Show>

      <Show when={result()}>
        <section
          class="border-border bg-card text-card-foreground mt-4 rounded-xl border p-4 text-sm whitespace-pre-wrap"
          aria-label="Result"
          data-testid="${slug}-result"
        >
          {result()}
        </section>
      </Show>
    </main>
  )
}
`,
  [`e2e/${slug}.spec.ts`]: `import { expect, test } from '@playwright/test'

import { mockModelApi, openFeaturePage, waitForApp } from './helpers'

const heading = { name: ${str(title)}, level: 1 }

test('${slug}: runs and shows the reply', async ({ page }) => {
  await mockModelApi(page, () => 'Hello from the model')
  await openFeaturePage(page, '/${slug}')
  await expect(page).toHaveTitle(/${title.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}/)
  await expect(page.getByRole('heading', heading)).toBeVisible()
  await page.getByLabel('Your text').fill('hi')
  await page.getByLabel('Your text').press('Control+Enter')
  await expect(page.getByTestId('${slug}-result')).toHaveText(
    'Hello from the model',
  )
})

test('${slug}: asks for a key when none is saved', async ({ page }) => {
  await openFeaturePage(page, '/${slug}', { key: false })
  await expect(page.getByTestId('api-key-notice')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Run' })).toBeDisabled()
})

test('${slug}: keeps the draft across a reload', async ({ page }) => {
  await mockModelApi(page, () => 'ok')
  await openFeaturePage(page, '/${slug}')
  await page.getByLabel('Your text').fill('keep me')
  await expect
    .poll(() =>
      page.evaluate(() =>
        localStorage.getItem('solid-free-chat:${slug}-draft-v1'),
      ),
    )
    .toContain('keep me')
  await page.reload()
  await waitForApp(page)
  await expect(page.getByLabel('Your text')).toHaveValue('keep me')
})

test('${slug}: shows a friendly error with Retry', async ({ page }) => {
  const calls = await mockModelApi(page, (n) =>
    n === 1 ? { status: 401, message: 'No auth' } : 'Second try worked',
  )
  await openFeaturePage(page, '/${slug}')
  await page.getByLabel('Your text').fill('hi')
  await page.getByRole('button', { name: 'Run' }).click()
  await expect(page.getByRole('alert')).toContainText(/key rejected/i)
  await expect(page.getByRole('alert')).not.toContainText('{')
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(page.getByTestId('${slug}-result')).toHaveText(
    'Second try worked',
  )
  expect(calls.count).toBe(2)
})
`,
}

const clash = Object.keys(files).filter((f) => existsSync(join(root, f)))
if (clash.length > 0) {
  console.error(`Already exists, nothing written:\n  ${clash.join('\n  ')}`)
  process.exit(1)
}
for (const [file, content] of Object.entries(files)) {
  mkdirSync(dirname(join(root, file)), { recursive: true })
  writeFileSync(join(root, file), content)
  console.log(`created ${file}`)
}

console.log(`
Next:
  1. Add it to the menu: in src/components/Header.tsx, add
       { to: '/${slug}', label: ${str(title)}, primary: false },
     to NAV_LINKS (primary: true puts it in the top bar instead of "More").
  2. npm run dev, then open /${slug}  (the dev server registers the route).
  3. Put your prompt and parsing in src/lib/${slug}.ts, with tests beside it.
  4. Work through the checklist in docs/adding-a-feature.md.
  5. npm run typecheck && npx vitest run src/lib/${slug}.test.ts &&
     npx playwright test e2e/${slug}.spec.ts --project=dev
`)
