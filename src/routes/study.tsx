import { createFileRoute } from '@tanstack/solid-router'
import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  onSettled,
} from 'solid-js'

import { ApiKeyNotice } from '../components/ApiKeyNotice'
import { FilterableModelSelect } from '../components/FilterableModelSelect'
import { StudyBrowse } from '../components/study/StudyBrowse'
import { StudyReview } from '../components/study/StudyReview'
import { BTN, PRIMARY } from '../components/study/styles'
import { messageToPlainText } from '../components/chat/chat-thread-utils'
import type { ChatUIMessage } from '../store/chat.store'
import type { ChatModelOption } from '../lib/chat-models'
import { hasAnyApiKey } from '../lib/connect-request'
import { loadChatStateAsync } from '../lib/chat-persistence'
import {
  FLASHCARD_SYSTEM_PROMPT,
  buildFlashcardMessages,
  countStreamingCards,
  deckToJson,
  deckToTsv,
  dueCards,
  dueCount,
  gradeCard,
  loadDecks,
  loadStudyDraft,
  loadStudySession,
  newDeck,
  parseDeckImport,
  parseFlashcards,
  saveDecks,
  saveStudyDraft,
  saveStudySession,
} from '../lib/flashcards'
import type { Deck, Grade, StudySession } from '../lib/flashcards'
import { isEditableTarget } from '../lib/keyboard-shortcuts'
import { modelErrorMessage, runModelText } from '../lib/model-run'
import { loadAllModelOptions } from '../lib/model-options'

export const Route = createFileRoute('/study')({
  component: Study,
  head: () => ({
    meta: [{ title: 'Study · Solid Free Chat' }],
  }),
})

function download(name: string, mime: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const fileSlug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'deck'

type View =
  | { kind: 'home' }
  | { kind: 'review'; deckId: string }
  | { kind: 'browse'; deckId: string }

function Study() {
  const [options, setOptions] = createSignal<ChatModelOption[]>([])
  const [pick, setPick] = createSignal('')
  const [source, setSource] = createSignal('')
  const [name, setName] = createSignal('')
  const [decks, setDecks] = createSignal<Deck[]>([])
  const [hasKey, setHasKey] = createSignal(true)
  const [generating, setGenerating] = createSignal(false)
  const [genElapsed, setGenElapsed] = createSignal(0)
  const [waitNote, setWaitNote] = createSignal('')
  const [streamCards, setStreamCards] = createSignal(0)
  const [error, setError] = createSignal('')
  const [reviewNote, setReviewNote] = createSignal('')
  const [view, setView] = createSignal<View>({ kind: 'home' })
  const [queue, setQueue] = createSignal<string[]>([])
  const [flipped, setFlipped] = createSignal(false)
  const [practice, setPractice] = createSignal(false)
  const [sessionTotal, setSessionTotal] = createSignal(0)
  const [confirmDeleteId, setConfirmDeleteId] = createSignal<string | null>(
    null,
  )
  const [importMsg, setImportMsg] = createSignal('')
  let abort: AbortController | undefined
  let running = false
  let reviewCardEl: HTMLDivElement | undefined
  let importInput: HTMLInputElement | undefined
  let elapsedTimer: ReturnType<typeof setInterval> | undefined

  const encode = (providerId: string, modelId: string) =>
    `${providerId}\n${modelId}`
  const target = () => {
    const raw = pick()
    const i = raw.indexOf('\n')
    return i < 0
      ? null
      : { providerId: raw.slice(0, i), modelId: raw.slice(i + 1) }
  }

  const persist = (next: Deck[]) => {
    setDecks(next)
    saveDecks(next)
  }

  const persistDraft = (src: string, deckName: string) => {
    setSource(src)
    setName(deckName)
    saveStudyDraft({ source: src, name: deckName })
  }

  // Shows the answer and saves that, so a reload keeps the card turned over.
  // `flipped()` would still read false here: Solid applies the write later.
  const flip = () => {
    setFlipped(true)
    const v = view()
    if (v.kind !== 'review') {
      saveStudySession(null)
      return
    }
    const session: StudySession = {
      deckId: v.deckId,
      queue: queue(),
      flipped: true,
      practice: practice(),
      total: sessionTotal(),
    }
    saveStudySession(session)
  }

  const focusCard = () => {
    queueMicrotask(() => reviewCardEl?.focus())
  }

  onSettled(() => {
    setDecks(loadDecks())
    const draft = loadStudyDraft()
    setSource(draft.source)
    setName(draft.name)
    setHasKey(hasAnyApiKey())
    void loadAllModelOptions().then((r) => {
      setOptions(r.options)
      setHasKey(hasAnyApiKey())
      if (!pick() && r.options[0]) {
        setPick(
          encode(r.options[0].providerId ?? 'openrouter', r.options[0].id),
        )
      }
    })
    const saved = loadStudySession()
    if (saved && loadDecks().some((d) => d.id === saved.deckId)) {
      setView({ kind: 'review', deckId: saved.deckId })
      setQueue(saved.queue)
      setFlipped(saved.flipped)
      setPractice(saved.practice)
      setSessionTotal(saved.total)
    }
    const onKey = (e: KeyboardEvent) => {
      if (view().kind !== 'review' || e.ctrlKey || e.metaKey || e.altKey) return
      if (isEditableTarget(e.target)) return
      if (e.key === ' ') {
        const tag = (e.target as HTMLElement | null)?.tagName
        if (tag === 'BUTTON' || tag === 'A') return
        e.preventDefault()
        if (!flipped()) flip()
      } else if (
        flipped() &&
        (e.key === '1' || e.key === '2' || e.key === '3')
      ) {
        e.preventDefault()
        grade(e.key === '1' ? 'again' : e.key === '2' ? 'good' : 'easy')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      abort?.abort()
      if (elapsedTimer) clearInterval(elapsedTimer)
    }
  })

  createEffect(confirmDeleteId, (id) => {
    if (!id) return
    const t = setTimeout(() => setConfirmDeleteId(null), 4000)
    return () => clearTimeout(t)
  })

  const canGenerate = () =>
    !generating() && source().trim().length > 0 && !!target() && hasKey()

  async function useCurrentChat() {
    setError('')
    const saved = await loadChatStateAsync()
    const id = saved?.currentConversationId
    const msgs: ChatUIMessage[] = id
      ? ((saved.messagesByConversationId[id] as ChatUIMessage[] | undefined) ??
        [])
      : []
    const text = msgs
      .map((m) => {
        const t = messageToPlainText(m).trim()
        return t ? `${m.role === 'user' ? 'User' : 'Assistant'}: ${t}` : ''
      })
      .filter(Boolean)
      .join('\n\n')
    if (!text) {
      setError('The current chat has no text to study yet.')
      return
    }
    const deckName =
      name().trim() ||
      ((id
        ? (saved.conversationsById[id] as { title?: string } | undefined)?.title
        : '') ??
        '')
    persistDraft(text, deckName)
  }

  function startElapsed() {
    const started = Date.now()
    setGenElapsed(0)
    if (elapsedTimer) clearInterval(elapsedTimer)
    elapsedTimer = setInterval(() => {
      setGenElapsed(Math.floor((Date.now() - started) / 1000))
    }, 500)
  }

  function stopElapsed() {
    if (elapsedTimer) {
      clearInterval(elapsedTimer)
      elapsedTimer = undefined
    }
  }

  async function generate() {
    const t = target()
    // A second click (or Ctrl+Enter) before the button turns off must not
    // start a second deck.
    if (!t || running) return
    running = true
    setError('')
    setGenerating(true)
    setWaitNote('')
    setStreamCards(0)
    startElapsed()
    abort?.abort()
    const controller = new AbortController()
    abort = controller
    let usedRouter = false
    try {
      const out = await runModelText({
        target: t,
        messages: buildFlashcardMessages(source()),
        systemPrompt: FLASHCARD_SYSTEM_PROMPT,
        temperature: 0.4,
        maxTokens: 2000,
        tools: [],
        signal: controller.signal,
        onNote: setWaitNote,
        onText: (soFar) => setStreamCards(countStreamingCards(soFar)),
        onRouterFallback: () => {
          usedRouter = true
        },
      })
      if (controller.signal.aborted) return
      const pairs = parseFlashcards(out)
      if (pairs.length === 0) {
        setError(
          'The model did not return usable flashcards. Try again or pick another model.',
        )
        return
      }
      const deck = newDeck(
        name().trim() ||
          source().trim().split('\n')[0].slice(0, 40) ||
          'Untitled deck',
        pairs,
      )
      persist([deck, ...decks()])
      persistDraft('', '')
      startReview(deck, false)
      if (usedRouter)
        setReviewNote(
          'The model you picked could not answer just now, so the Free Models Router wrote these cards.',
        )
    } catch (e) {
      if (!controller.signal.aborted)
        setError(modelErrorMessage(e, t.providerId))
    } finally {
      running = false
      stopElapsed()
      setGenerating(false)
      setStreamCards(0)
    }
  }

  const activeDeck = createMemo(() => {
    const v = view()
    if (v.kind === 'home') return undefined
    return decks().find((d) => d.id === v.deckId)
  })

  function startReview(d: Deck, asPractice: boolean) {
    setReviewNote('')
    const ids = asPractice
      ? d.cards.map((c) => c.id)
      : dueCards(d).map((c) => c.id)
    setPractice(asPractice)
    setQueue(ids)
    setSessionTotal(ids.length || d.cards.length)
    setFlipped(false)
    setView({ kind: 'review', deckId: d.id })
    saveStudySession({
      deckId: d.id,
      queue: ids,
      flipped: false,
      practice: asPractice,
      total: ids.length || d.cards.length,
    })
    focusCard()
  }

  function grade(g: Grade) {
    const d = activeDeck()
    const id = queue()[0]
    const c = d?.cards.find((x) => x.id === id)
    if (!d || !c || !flipped()) return
    if (!practice()) {
      const graded = gradeCard(c, g)
      persist(
        decks().map((x) =>
          x.id === d.id
            ? { ...x, cards: x.cards.map((k) => (k.id === c.id ? graded : k)) }
            : x,
        ),
      )
    }
    // "Again" cards come back at the end of this session (scheduled mode only).
    const nextQueue =
      !practice() && g === 'again'
        ? [...queue().slice(1), c.id]
        : queue().slice(1)
    setQueue(nextQueue)
    setFlipped(false)
    saveStudySession({
      deckId: d.id,
      queue: nextQueue,
      flipped: false,
      practice: practice(),
      total: sessionTotal(),
    })
    focusCard()
  }

  function updateDeck(next: Deck) {
    persist(decks().map((d) => (d.id === next.id ? next : d)))
  }

  function remove(d: Deck) {
    persist(decks().filter((x) => x.id !== d.id))
    setConfirmDeleteId(null)
    const v = view()
    if (v.kind !== 'home' && v.deckId === d.id) {
      setView({ kind: 'home' })
      saveStudySession(null)
    }
  }

  function onImportFile(file: File) {
    setImportMsg('')
    setError('')
    void file.text().then((raw) => {
      const parsed = parseDeckImport(raw)
      if (!parsed) {
        setError('Could not import that file. Use a deck JSON export.')
        return
      }
      const deck = newDeck(parsed.name, parsed.cards)
      persist([deck, ...decks()])
      setImportMsg(`Imported “${deck.name}” (${deck.cards.length} cards).`)
    })
  }

  const genStatus = () => {
    if (!generating()) return ''
    const cards = streamCards()
    const sec = genElapsed()
    if (waitNote()) return `${waitNote()} (${sec}s so far)`
    const cardBit =
      cards > 0 ? `${cards} card${cards === 1 ? '' : 's'} so far · ` : ''
    return `Generating… ${cardBit}${sec}s`
  }

  return (
    <main class="mx-auto max-w-3xl px-4 py-8">
      <h1 class="text-foreground mb-1 text-3xl font-bold tracking-tight">
        Study
      </h1>
      <p class="text-muted-foreground mb-4 text-sm">
        Turn a chat or notes into flashcards and review them with spaced
        repetition. Decks stay in this browser.
      </p>

      <Show when={!hasKey()}>
        <ApiKeyNotice action="generate flashcards" />
      </Show>

      <Show when={view().kind === 'browse' ? activeDeck() : undefined}>
        {(d) => (
          <StudyBrowse
            deck={d()}
            onChange={updateDeck}
            onBack={() => {
              setView({ kind: 'home' })
              saveStudySession(null)
            }}
            onStartReview={(asPractice) => startReview(d(), asPractice)}
          />
        )}
      </Show>

      <Show when={view().kind === 'review' ? activeDeck() : undefined}>
        {(d) => (
          <StudyReview
            deck={d()}
            queue={queue()}
            total={sessionTotal()}
            flipped={flipped()}
            practice={practice()}
            note={reviewNote()}
            onFlip={flip}
            onGrade={grade}
            onBack={() => {
              setView({ kind: 'home' })
              saveStudySession(null)
            }}
            onPracticeAll={() => startReview(d(), true)}
            cardRef={(el) => {
              reviewCardEl = el
            }}
          />
        )}
      </Show>

      <Show when={view().kind === 'home'}>
        <>
          <section
            class="border-border bg-card mb-6 rounded-xl border p-4"
            aria-label="Generate flashcards"
          >
            <div class="mb-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                class={BTN}
                onClick={() => void useCurrentChat()}
              >
                Use current chat
              </button>
              <FilterableModelSelect
                label="Study model"
                placeholder="Choose model…"
                class="border-input bg-background max-w-64 min-w-0 rounded-lg border px-2 py-1.5 text-sm"
                value={pick}
                options={options}
                onChange={setPick}
              />
              <button
                type="button"
                class={BTN}
                onClick={() => importInput?.click()}
              >
                Import JSON
              </button>
              <input
                ref={(el) => {
                  importInput = el
                }}
                type="file"
                accept="application/json,.json"
                class="sr-only"
                aria-label="Import deck JSON"
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0]
                  if (file) onImportFile(file)
                  e.currentTarget.value = ''
                }}
              />
            </div>
            <textarea
              aria-label="Study source text"
              class="border-border bg-background text-foreground mb-2 min-h-32 w-full rounded-lg border p-3 text-sm"
              placeholder="Paste notes or text to study, or use the current chat…"
              value={source()}
              onInput={(e) => persistDraft(e.currentTarget.value, name())}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault()
                  if (canGenerate()) void generate()
                }
              }}
            />
            <div class="flex flex-wrap gap-2">
              <input
                aria-label="Deck name"
                class="border-border bg-background min-w-0 flex-1 rounded-lg border px-3 py-2 text-sm"
                placeholder="Deck name (optional)"
                value={name()}
                onInput={(e) => persistDraft(source(), e.currentTarget.value)}
              />
              <button
                type="button"
                class={PRIMARY}
                disabled={!canGenerate()}
                title={
                  !hasKey()
                    ? 'Add an API key to generate'
                    : !source().trim()
                      ? 'Paste some text first'
                      : undefined
                }
                onClick={() => void generate()}
              >
                {generating() ? 'Generating…' : 'Generate flashcards'}
              </button>
              <Show when={generating()}>
                <button
                  type="button"
                  class={BTN}
                  onClick={() => abort?.abort()}
                >
                  Cancel
                </button>
              </Show>
            </div>
            <Show when={generating()}>
              <p
                class="text-muted-foreground mt-2 text-sm"
                role="status"
                aria-live="polite"
                data-testid="gen-progress"
              >
                {genStatus()}
              </p>
            </Show>
            <Show when={importMsg()}>
              <p class="text-muted-foreground mt-2 text-sm" role="status">
                {importMsg()}
              </p>
            </Show>
            <Show when={error()}>
              <p class="text-destructive mt-2 text-sm" role="alert">
                {error()}
              </p>
            </Show>
          </section>

          <h2 class="text-foreground mb-2 text-lg font-semibold">Decks</h2>
          <Show
            when={decks().length > 0}
            fallback={
              <p class="text-muted-foreground text-sm">
                No decks yet. Generate your first one above.
              </p>
            }
          >
            <ul class="flex flex-col gap-2">
              <For each={decks()} keyed={(d) => d.id}>
                {(deck) => {
                  const d = () => deck()
                  return (
                    <li
                      class="border-border bg-card flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border p-3"
                      data-testid="deck-row"
                    >
                      <div class="mr-auto min-w-0 max-w-full">
                        <div class="text-foreground truncate text-sm font-medium">
                          {d().name}
                        </div>
                        <div class="text-muted-foreground text-xs">
                          {d().cards.length} cards ·{' '}
                          <span data-testid="due-count">{dueCount(d())}</span>{' '}
                          due
                        </div>
                      </div>
                      <div class="flex flex-wrap gap-2">
                        <button
                          type="button"
                          class={PRIMARY}
                          onClick={() => startReview(d(), false)}
                        >
                          Review
                        </button>
                        <button
                          type="button"
                          class={BTN}
                          onClick={() =>
                            setView({ kind: 'browse', deckId: d().id })
                          }
                        >
                          Browse cards
                        </button>
                        <button
                          type="button"
                          class={BTN}
                          aria-label={`Export ${d().name} as JSON`}
                          onClick={() =>
                            download(
                              `${fileSlug(d().name)}.json`,
                              'application/json',
                              deckToJson(d()),
                            )
                          }
                        >
                          JSON
                        </button>
                        <button
                          type="button"
                          class={BTN}
                          aria-label={`Export ${d().name} as Anki TSV`}
                          onClick={() =>
                            download(
                              `${fileSlug(d().name)}.tsv`,
                              'text/tab-separated-values',
                              deckToTsv(d()),
                            )
                          }
                        >
                          TSV
                        </button>
                        <Show
                          when={confirmDeleteId() === d().id}
                          fallback={
                            <button
                              type="button"
                              class={BTN}
                              aria-label={`Delete ${d().name}`}
                              onClick={() => setConfirmDeleteId(d().id)}
                            >
                              Delete
                            </button>
                          }
                        >
                          <button
                            type="button"
                            class="border-destructive text-destructive hover:bg-destructive/10 rounded-lg border px-3 py-1.5 text-sm font-medium"
                            aria-label={`Confirm delete ${d().name}`}
                            onClick={() => remove(d())}
                          >
                            Confirm delete
                          </button>
                          <button
                            type="button"
                            class={BTN}
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            Cancel
                          </button>
                        </Show>
                      </div>
                    </li>
                  )
                }}
              </For>
            </ul>
          </Show>
        </>
      </Show>
    </main>
  )
}
