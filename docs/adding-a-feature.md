# Adding a feature page

Every feature page (Review, Arena, Study, Roundtable, Gallery…) is built from
the same few parts. Use them and the page gets queueing, retries, rate-limit
waits, friendly errors and saved drafts without writing any of that again.

## Start here

```sh
npm run new:feature -- summarize "Summarize"
```

This creates four files, and the page works straight away:

| File                        | What goes in it                                       |
| --------------------------- | ----------------------------------------------------- |
| `src/routes/summarize.tsx`  | The screen. Wiring only.                              |
| `src/lib/summarize.ts`      | Prompts, parsing, the saved draft. No browser needed. |
| `src/lib/summarize.test.ts` | Unit tests for the above.                             |
| `e2e/summarize.spec.ts`     | Browser tests: run, no key, draft, error + Retry.     |

Then add the page to `NAV_LINKS` in `src/components/Header.tsx` (the script
prints the exact line) and add a link on the About page.

## The parts

| Need                                 | Use                                                 | From                              |
| ------------------------------------ | --------------------------------------------------- | --------------------------------- |
| Ask a model for a whole reply        | `runModelText({ target, prompt, signal, onNote })`  | `src/lib/model-run.ts`            |
| Stream a reply piece by piece        | `streamModel(...)`                                  | `src/lib/model-run.ts`            |
| Running / waiting / error state      | `createModelTask()`                                 | `src/lib/create-model-task.ts`    |
| Turn a failure into a sentence       | `modelErrorMessage(error, providerId)`              | `src/lib/model-run.ts`            |
| Short error for a column or row      | `briefErrorText(modelErrorInfo(error, providerId))` | `src/lib/model-run.ts`            |
| Model picker                         | `<ModelSelect value={sel} onChange={setSel} />`     | `src/components/ModelSelect.tsx`  |
| Remembered model choice              | `loadToolModelSelection()`                          | `src/lib/model-options.ts`        |
| "Add an API key" banner              | `<ApiKeyNotice action="summarize text" />`          | `src/components/ApiKeyNotice.tsx` |
| Is a key saved?                      | `hasApiKeyFor(providerId)` / `hasAnyApiKey()`       | `src/lib/connect-request.ts`      |
| Keep what the user typed             | `createDraftStore(key, defaults)`                   | `src/lib/draft-store.ts`          |
| Undo for a destructive action        | `<UndoToast />`                                     | `src/components/UndoToast.tsx`    |
| Fake the model API in a browser test | `mockModelApi(page, reply)`, `openFeaturePage(...)` | `e2e/helpers.ts`                  |

### Rules that keep pages working when several run at once

- **Never call `fetch`, `runAgent` or a provider SDK from a page.** Go through
  `model-run.ts`. It sends every request through one shared pool
  (`src/lib/harness/request-pool.ts`) that limits how many run at once per
  provider and per model, spaces them out, and waits and retries when a
  provider is rate limited or busy.
- **Do not add your own retry loop.** The pool already tries up to four times.
  A second loop multiplies the two (4 × yours) against a provider that is
  already refusing.
- **Always pass `signal` and `onNote`.** `signal` lets Stop and leaving the
  page free the slot for other requests. `onNote` is the text to show while
  nothing is arriving ("Waiting for a free slot…", "Rate limited, retrying in
  4s…"); it is called with `''` when the request moves again.
- **Running many requests?** Start them all and let the pool order them; give
  each its own `onNote` so every row can say why it is waiting. Arena
  (`src/lib/arena.ts`) is the example.

## Checklist before calling it done

- [ ] Tab title set in `head` (`"<Page> · Solid Free Chat"`).
- [ ] With no key saved: `ApiKeyNotice` shows and the main button is off.
- [ ] A disabled main button always says why, in text next to it.
- [ ] Ctrl/Cmd+Enter runs from the main text box.
- [ ] A Stop button while running; stopping leaves any partial result usable.
- [ ] The wait note is on screen while a request is queued or retrying.
- [ ] Failures show a sentence in a `role="alert"` element with a Retry
      button. Never raw JSON, a status code alone, or a stack trace.
- [ ] What the user typed survives a reload and a visit to another page.
- [ ] Anything that deletes user work asks first or offers Undo.
- [ ] Browser storage is read in `onSettled`, not while rendering (the page is
      server-rendered first; reading early causes a hydration mismatch).
- [ ] At 390px wide nothing scrolls sideways and every control is reachable.
- [ ] Every control has a name a screen reader can read; status changes are in
      a `role="status"` element.
- [ ] Logic lives in `src/lib/<slug>.ts` with unit tests; saved data is
      checked on load so old or damaged data cannot break the page.
- [ ] The e2e spec covers: happy path, no key, draft kept, error then Retry.

## Checking your work

```sh
npm run typecheck
npx vitest run src/lib/summarize.test.ts
npx playwright test e2e/summarize.spec.ts --project=dev
```

Things that commonly trip up a browser test here:

- **Typing before the page is interactive is lost.** `openFeaturePage` waits
  for `html[data-ready="true"]`; after `page.reload()` call `waitForApp(page)`.
- **A mocked 429 with `Retry-After` is only seen by the app if the response
  also sends `access-control-expose-headers: retry-after`.** `mockModelApi`
  does this for you. With a long `retryAfter` the pool fails fast and that
  model stays cooling down, so a Retry click fails again by design; use a 401
  when you want to test "error, then Retry succeeds".
- **A 5xx or a short 429 is retried by the pool** (seconds of backoff), so the
  error appears only after the retries run out.
