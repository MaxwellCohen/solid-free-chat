import { createFileRoute } from '@tanstack/solid-router'
import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onSettled,
} from 'solid-js'

import { ApiKeyNotice } from '../components/ApiKeyNotice'
import { ModelSelect } from '../components/ModelSelect'
import { modelErrorMessage, runModelText } from '../lib/model-run'
import { loadToolModelSelection } from '../lib/model-options'
import type { ModelSelection } from '../lib/model-options'
import { loadStoredApiKey } from '../lib/openrouter-key-storage'
import { getProvider } from '../lib/providers'
import {
  acceptAllSuggestions,
  applySuggestion,
  buildReviewSystemPrompt,
  loadReviewDraft,
  readReviewComments,
  saveReviewDraft,
  segmentText,
} from '../lib/writing-review'
import type {
  ReviewComment,
  ReviewFocus,
  ReviewUndoEntry,
} from '../lib/writing-review'

const REVIEW_UNREADABLE =
  'The model replied, but not with a list of comments the app could read, so this draft was not checked. Review again, or pick another model.'

export const Route = createFileRoute('/review')({
  component: Review,
  head: () => ({
    meta: [{ title: 'Writing review · Solid Free Chat' }],
  }),
})

const FOCUSES: { id: ReviewFocus; label: string }[] = [
  { id: 'editor', label: 'Editor' },
  { id: 'copy-edit', label: 'Copy edit' },
  { id: 'critique', label: 'Critique' },
]

function Review() {
  const [modelSel, setModelSel] = createSignal<ModelSelection>({
    providerId: 'openrouter',
    modelId: 'openrouter/free',
  })
  const [text, setText] = createSignal('')
  const [focus, setFocus] = createSignal<ReviewFocus>('editor')
  const [reviewedText, setReviewedText] = createSignal<string | null>(null)
  const [comments, setComments] = createSignal<ReviewComment[]>([])
  const [initialCommentCount, setInitialCommentCount] = createSignal(0)
  const [activeId, setActiveId] = createSignal<string | null>(null)
  const [loading, setLoading] = createSignal(false)
  const [error, setError] = createSignal('')
  const [status, setStatus] = createSignal('')
  const [waitNote, setWaitNote] = createSignal('')
  const [undoStack, setUndoStack] = createSignal<ReviewUndoEntry[]>([])
  const [copied, setCopied] = createSignal(false)
  const [hasProviderKey, setHasProviderKey] = createSignal(true)
  let abort: AbortController | undefined
  let copyTimer: ReturnType<typeof setTimeout> | undefined

  const refreshKey = (providerId: string) =>
    setHasProviderKey(!!loadStoredApiKey(providerId).key.trim())

  const persistDraft = (nextText: string, nextFocus: ReviewFocus) => {
    setText(nextText)
    setFocus(nextFocus)
    saveReviewDraft({ text: nextText, focus: nextFocus })
  }

  onSettled(() => {
    const sel = loadToolModelSelection()
    setModelSel(sel)
    refreshKey(sel.providerId)
    const draft = loadReviewDraft()
    setText(draft.text)
    setFocus(draft.focus)
  })

  createEffect(modelSel, (sel) => {
    refreshKey(sel.providerId)
  })

  const annotated = createMemo(() => {
    const t = reviewedText()
    return t === null ? null : segmentText(t, comments())
  })

  const pushUndo = () => {
    setUndoStack((stack) => [
      ...stack,
      { text: reviewedText() ?? text(), comments: comments() },
    ])
  }

  const dismiss = (id: string) => {
    pushUndo()
    setComments((list) => list.filter((c) => c.id !== id))
    if (activeId() === id) setActiveId(null)
  }

  const accept = (comment: ReviewComment) => {
    const current = reviewedText() ?? ''
    if (
      comment.suggestion !== undefined &&
      current.indexOf(comment.quote) === -1
    ) {
      setStatus('That quote is no longer in the text — dismissed.')
      dismiss(comment.id)
      return
    }
    pushUndo()
    const next = applySuggestion(current, comment)
    setReviewedText(next)
    persistDraft(next, focus())
    setComments((list) => list.filter((c) => c.id !== comment.id))
    if (activeId() === comment.id) setActiveId(null)
  }

  const acceptAll = () => {
    pushUndo()
    const {
      text: next,
      remaining,
      applied,
    } = acceptAllSuggestions(reviewedText() ?? '', comments())
    setReviewedText(next)
    persistDraft(next, focus())
    setComments(remaining)
    setActiveId(null)
    setStatus(
      applied === 0
        ? 'No suggestions could be applied.'
        : `Accepted ${applied} suggestion${applied === 1 ? '' : 's'}.`,
    )
  }

  const undo = () => {
    const stack = undoStack()
    if (stack.length === 0) return
    const prev = stack[stack.length - 1]
    setUndoStack(stack.slice(0, -1))
    setReviewedText(prev.text)
    persistDraft(prev.text, focus())
    setComments(prev.comments)
    setStatus('Undid last change.')
  }

  const selectComment = (id: string) => {
    setActiveId(id)
    queueMicrotask(() => {
      document
        .getElementById(`review-comment-${id}`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
      document
        .getElementById(`review-mark-${id}`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    })
  }

  const copyReviewed = async () => {
    const t = reviewedText() ?? text()
    try {
      await navigator.clipboard.writeText(t)
      setCopied(true)
      if (copyTimer) clearTimeout(copyTimer)
      copyTimer = setTimeout(() => setCopied(false), 2000)
    } catch {
      setError('Could not copy to the clipboard.')
    }
  }

  const runReview = async () => {
    const sel = modelSel()
    const input = text()
    if (!input.trim()) return
    abort?.abort()
    const controller = new AbortController()
    abort = controller
    const stale = () => controller.signal.aborted || abort !== controller
    setLoading(true)
    setWaitNote('')
    setError('')
    setStatus('')
    setComments([])
    setInitialCommentCount(0)
    setUndoStack([])
    setReviewedText(input)
    let usedRouter = false
    try {
      const ask = () =>
        runModelText({
          target: sel,
          prompt: input,
          systemPrompt: buildReviewSystemPrompt(focus()),
          signal: controller.signal,
          onNote: (note) => {
            if (!stale()) setWaitNote(note)
          },
          onRouterFallback: () => {
            usedRouter = true
          },
        })
      let parsed = readReviewComments(await ask())
      if (stale()) return
      if (!parsed) {
        // Free models sometimes answer in prose; one more try usually works.
        setWaitNote('The reply could not be read — asking once more…')
        parsed = readReviewComments(await ask())
        if (stale()) return
        setWaitNote('')
      }
      if (usedRouter)
        setStatus(
          'The model you picked could not answer just now, so the Free Models Router did this review.',
        )
      if (!parsed) {
        // Saying "No issues found" here would be wrong: we could not tell.
        setStatus('')
        setError(REVIEW_UNREADABLE)
        setReviewedText(null)
        return
      }
      setComments(parsed)
      setInitialCommentCount(parsed.length)
    } catch (e) {
      if (!stale()) {
        if (controller.signal.aborted) {
          setStatus('Review stopped.')
          setReviewedText(null)
          setComments([])
        } else {
          setError(modelErrorMessage(e, sel.providerId))
          setReviewedText(null)
          setComments([])
        }
      }
    } finally {
      if (abort === controller) setLoading(false)
    }
  }

  const stopReview = () => {
    abort?.abort()
    setLoading(false)
    setReviewedText(null)
    setComments([])
    setInitialCommentCount(0)
    setStatus('Review stopped.')
  }

  const emptyHandled = () =>
    reviewedText() !== null && !loading() && comments().length === 0 && !error()

  onCleanup(() => {
    abort?.abort()
    if (copyTimer) clearTimeout(copyTimer)
  })

  return (
    <main class="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 lg:grid lg:grid-cols-[1fr_20rem]">
      <section class="min-w-0 lg:min-w-0">
        <div class="mb-3 flex flex-wrap items-center gap-2">
          <h1 class="text-foreground mr-auto text-2xl font-bold tracking-tight">
            Writing review
          </h1>
          <ModelSelect value={modelSel} onChange={setModelSel} />
          <div
            class="flex flex-wrap gap-1"
            role="group"
            aria-label="Review focus"
          >
            <For each={FOCUSES}>
              {(f) => (
                <button
                  type="button"
                  class={[
                    'rounded-md px-2.5 py-1.5 text-sm font-medium transition-colors',
                    focus() === f.id
                      ? 'bg-muted text-foreground'
                      : 'text-muted-foreground hover:text-foreground',
                  ]}
                  aria-pressed={focus() === f.id ? 'true' : 'false'}
                  onClick={() => persistDraft(text(), f.id)}
                >
                  {f.label}
                </button>
              )}
            </For>
          </div>
          <Show
            when={loading()}
            fallback={
              <button
                type="button"
                class="bg-primary text-primary-foreground rounded-lg px-3 py-1.5 text-sm font-medium disabled:opacity-50"
                disabled={!text().trim() || !hasProviderKey()}
                title={
                  !hasProviderKey()
                    ? `Add a ${getProvider(modelSel().providerId).name} key first`
                    : !text().trim()
                      ? 'Paste some writing first'
                      : undefined
                }
                onClick={() => void runReview()}
              >
                Review
              </button>
            }
          >
            <button
              type="button"
              class="border-border text-foreground hover:bg-muted rounded-lg border px-3 py-1.5 text-sm font-medium"
              onClick={stopReview}
            >
              Stop
            </button>
          </Show>
        </div>

        <Show when={!hasProviderKey() && !loading()}>
          <ApiKeyNotice
            action={`review with ${getProvider(modelSel().providerId).name}`}
          />
        </Show>

        <Show when={error()}>
          <p class="text-destructive mb-3 text-sm" role="alert">
            {error()}
          </p>
        </Show>
        <Show when={status()}>
          <p class="text-muted-foreground mb-3 text-sm" role="status">
            {status()}
          </p>
        </Show>
        <Show when={loading()}>
          <p
            class="text-muted-foreground mb-3 text-sm"
            role="status"
            aria-live="polite"
            data-testid="review-loading"
          >
            {waitNote() || 'Reviewing your writing…'}
          </p>
        </Show>

        <Show
          when={annotated()}
          fallback={
            <textarea
              aria-label="Writing to review"
              class="border-border bg-card text-foreground min-h-[60vh] w-full rounded-2xl border p-5 font-serif text-lg leading-relaxed"
              placeholder="Paste or write your post here…"
              value={text()}
              onInput={(e) => persistDraft(e.currentTarget.value, focus())}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault()
                  if (!loading() && text().trim() && hasProviderKey()) {
                    void runReview()
                  }
                }
              }}
            />
          }
        >
          {(a) => (
            <article
              class="border-border bg-card text-foreground relative rounded-2xl border p-5 font-serif text-lg leading-relaxed whitespace-pre-wrap"
              aria-busy={loading() ? 'true' : 'false'}
            >
              <Show when={loading()}>
                <div
                  class="bg-card/70 absolute inset-0 z-10 rounded-2xl"
                  aria-hidden="true"
                />
              </Show>
              <For each={a().segments}>
                {(seg) =>
                  seg.type === 'mark' ? (
                    <button
                      type="button"
                      id={`review-mark-${seg.comment.id}`}
                      aria-label={`${seg.comment.kind} highlight: ${seg.comment.comment}`}
                      class={[
                        'inline rounded px-0.5 font-serif text-[length:inherit] leading-[inherit]',
                        activeId() === seg.comment.id
                          ? 'bg-primary/30 ring-primary ring-1'
                          : 'bg-primary/10',
                      ]}
                      onClick={() => selectComment(seg.comment.id)}
                    >
                      {seg.text}
                    </button>
                  ) : (
                    seg.text
                  )
                }
              </For>
              <div
                class="mt-6 flex flex-wrap gap-3"
                style={{ 'font-family': 'var(--font-sans, inherit)' }}
              >
                <button
                  type="button"
                  class="text-primary text-sm font-medium not-italic underline-offset-4 hover:underline"
                  onClick={() => {
                    abort?.abort()
                    setReviewedText(null)
                    setComments([])
                    setInitialCommentCount(0)
                    setUndoStack([])
                    setStatus('')
                  }}
                >
                  Edit text
                </button>
                <button
                  type="button"
                  class="text-primary text-sm font-medium not-italic underline-offset-4 hover:underline"
                  onClick={() => void copyReviewed()}
                >
                  {copied() ? 'Copied' : 'Copy text'}
                </button>
                <Show when={undoStack().length > 0}>
                  <button
                    type="button"
                    class="text-muted-foreground hover:text-foreground text-sm font-medium not-italic"
                    onClick={undo}
                  >
                    Undo
                  </button>
                </Show>
              </div>
            </article>
          )}
        </Show>
      </section>

      <aside class="border-border bg-background space-y-3 max-lg:sticky max-lg:bottom-0 max-lg:z-20 max-lg:max-h-[42vh] max-lg:overflow-auto max-lg:rounded-t-xl max-lg:border max-lg:p-3 lg:sticky lg:top-4 lg:self-start">
        <Show when={reviewedText() !== null && !loading()}>
          <div class="flex flex-wrap items-center justify-between gap-2">
            <p class="text-muted-foreground text-xs" role="status">
              {comments().length} comment{comments().length === 1 ? '' : 's'}{' '}
              remaining
            </p>
            <Show when={comments().some((c) => c.suggestion !== undefined)}>
              <button
                type="button"
                class="text-primary text-xs font-medium underline-offset-4 hover:underline"
                onClick={acceptAll}
              >
                Accept all
              </button>
            </Show>
          </div>
        </Show>
        <Show when={emptyHandled()}>
          <p class="text-muted-foreground text-sm" role="status">
            {initialCommentCount() === 0
              ? 'No issues found.'
              : 'All feedback handled.'}
          </p>
        </Show>
        <For each={comments()} keyed={(c) => c.id}>
          {(comment) => {
            const c = () => comment()
            return (
              <div
                id={`review-comment-${c().id}`}
                role="button"
                tabindex={0}
                aria-pressed={activeId() === c().id ? 'true' : 'false'}
                class={[
                  'border-border bg-card rounded-xl border p-3 text-sm outline-none',
                  activeId() === c().id && 'ring-primary ring-2',
                ]}
                onClick={() => selectComment(c().id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    selectComment(c().id)
                  }
                }}
              >
                <div class="text-muted-foreground mb-1 text-xs font-semibold uppercase">
                  {c().kind}
                </div>
                <p class="text-foreground">{c().comment}</p>
                <Show when={c().suggestion !== undefined}>
                  <p class="bg-muted mt-2 rounded-md p-2">{c().suggestion}</p>
                </Show>
                <div class="mt-2 flex gap-2">
                  <Show when={c().suggestion !== undefined}>
                    <button
                      type="button"
                      class="text-primary font-medium"
                      onClick={(e) => {
                        e.stopPropagation()
                        accept(c())
                      }}
                    >
                      Accept
                    </button>
                  </Show>
                  <button
                    type="button"
                    class="text-muted-foreground hover:text-foreground"
                    onClick={(e) => {
                      e.stopPropagation()
                      dismiss(c().id)
                    }}
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            )
          }}
        </For>
      </aside>
    </main>
  )
}
