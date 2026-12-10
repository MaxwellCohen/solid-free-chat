import { For, Show, createSignal } from 'solid-js'

import {
  addCard,
  deleteCard,
  formatDueIn,
  renameDeck,
  updateCard,
} from '../../lib/flashcards'
import type { Deck } from '../../lib/flashcards'
import { BTN, PRIMARY } from './styles'

export function StudyBrowse(props: {
  deck: Deck
  onChange: (deck: Deck) => void
  onBack: () => void
  onStartReview: (practice: boolean) => void
}) {
  const [rename, setRename] = createSignal(props.deck.name)
  const [editingId, setEditingId] = createSignal<string | null>(null)
  const [editQ, setEditQ] = createSignal('')
  const [editA, setEditA] = createSignal('')
  const [confirmDeleteId, setConfirmDeleteId] = createSignal<string | null>(
    null,
  )
  const [newQ, setNewQ] = createSignal('')
  const [newA, setNewA] = createSignal('')

  const startEdit = (id: string, q: string, a: string) => {
    setEditingId(id)
    setEditQ(q)
    setEditA(a)
    setConfirmDeleteId(null)
  }

  const commitEdit = () => {
    const id = editingId()
    if (!id) return
    props.onChange(updateCard(props.deck, id, { q: editQ(), a: editA() }))
    setEditingId(null)
  }

  const commitRename = () => {
    const next = renameDeck(props.deck, rename())
    if (next.name !== props.deck.name) props.onChange(next)
    setRename(next.name)
  }

  return (
    <section aria-label={`Browse ${props.deck.name}`}>
      <div class="mb-3 flex flex-wrap items-center gap-2">
        <button type="button" class={BTN} onClick={props.onBack}>
          Back to decks
        </button>
        <input
          aria-label="Rename deck"
          class="border-border bg-background text-foreground min-w-0 flex-1 rounded-lg border px-3 py-1.5 text-sm font-medium"
          value={rename()}
          onInput={(e) => setRename(e.currentTarget.value)}
          onBlur={commitRename}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              ;(e.currentTarget as HTMLInputElement).blur()
            }
          }}
        />
        <button
          type="button"
          class={PRIMARY}
          onClick={() => props.onStartReview(false)}
        >
          Review due
        </button>
        <button
          type="button"
          class={BTN}
          onClick={() => props.onStartReview(true)}
        >
          Practice all
        </button>
      </div>

      <p class="text-muted-foreground mb-3 text-xs" role="status">
        {props.deck.cards.length} cards · Practice all does not change due dates
      </p>

      <ul class="mb-4 flex flex-col gap-2">
        <For each={props.deck.cards} keyed={(c) => c.id}>
          {(card) => {
            const c = () => card()
            return (
              <li
                class="border-border bg-card rounded-xl border p-3"
                data-testid="browse-card"
              >
                <Show
                  when={editingId() === c().id}
                  fallback={
                    <>
                      <p class="text-foreground text-sm font-medium break-words">
                        {c().q}
                      </p>
                      <p class="text-muted-foreground mt-1 text-sm break-words">
                        {c().a}
                      </p>
                      <p class="text-muted-foreground mt-1 text-xs">
                        Due{' '}
                        {c().due <= Date.now()
                          ? 'now'
                          : `in ${formatDueIn(c().due)}`}
                      </p>
                      <div class="mt-2 flex flex-wrap gap-2">
                        <button
                          type="button"
                          class={BTN}
                          onClick={() => startEdit(c().id, c().q, c().a)}
                        >
                          Edit
                        </button>
                        <Show
                          when={confirmDeleteId() === c().id}
                          fallback={
                            <button
                              type="button"
                              class={BTN}
                              onClick={() => setConfirmDeleteId(c().id)}
                            >
                              Delete
                            </button>
                          }
                        >
                          <button
                            type="button"
                            class="border-destructive text-destructive hover:bg-destructive/10 rounded-lg border px-3 py-1.5 text-sm font-medium"
                            onClick={() => {
                              props.onChange(deleteCard(props.deck, c().id))
                              setConfirmDeleteId(null)
                            }}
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
                    </>
                  }
                >
                  <textarea
                    aria-label="Question"
                    class="border-border bg-background text-foreground mb-2 min-h-16 w-full rounded-lg border p-2 text-sm"
                    value={editQ()}
                    onInput={(e) => setEditQ(e.currentTarget.value)}
                  />
                  <textarea
                    aria-label="Answer"
                    class="border-border bg-background text-foreground mb-2 min-h-16 w-full rounded-lg border p-2 text-sm"
                    value={editA()}
                    onInput={(e) => setEditA(e.currentTarget.value)}
                  />
                  <div class="flex flex-wrap gap-2">
                    <button type="button" class={PRIMARY} onClick={commitEdit}>
                      Save
                    </button>
                    <button
                      type="button"
                      class={BTN}
                      onClick={() => setEditingId(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </Show>
              </li>
            )
          }}
        </For>
      </ul>

      <div
        class="border-border bg-card rounded-xl border p-3"
        aria-label="Add card"
      >
        <h3 class="text-foreground mb-2 text-sm font-semibold">Add card</h3>
        <textarea
          aria-label="New question"
          class="border-border bg-background text-foreground mb-2 min-h-16 w-full rounded-lg border p-2 text-sm"
          placeholder="Question"
          value={newQ()}
          onInput={(e) => setNewQ(e.currentTarget.value)}
        />
        <textarea
          aria-label="New answer"
          class="border-border bg-background text-foreground mb-2 min-h-16 w-full rounded-lg border p-2 text-sm"
          placeholder="Answer"
          value={newA()}
          onInput={(e) => setNewA(e.currentTarget.value)}
        />
        <button
          type="button"
          class={PRIMARY}
          disabled={!newQ().trim() || !newA().trim()}
          onClick={() => {
            props.onChange(addCard(props.deck, newQ(), newA()))
            setNewQ('')
            setNewA('')
          }}
        >
          Add card
        </button>
      </div>
    </section>
  )
}
