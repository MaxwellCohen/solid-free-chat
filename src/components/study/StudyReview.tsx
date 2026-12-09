import { Show, createMemo } from 'solid-js'

import { formatDueIn, nextDueAt } from '../../lib/flashcards'
import type { Deck, Grade } from '../../lib/flashcards'
import { BTN, PRIMARY } from './styles'

export function StudyReview(props: {
  deck: Deck
  queue: string[]
  total: number
  flipped: boolean
  practice: boolean
  /** Shown under the header, e.g. which model wrote the cards. */
  note?: string
  onFlip: () => void
  onGrade: (g: Grade) => void
  onBack: () => void
  onPracticeAll: () => void
  cardRef?: (el: HTMLDivElement) => void
}) {
  const current = createMemo(() =>
    props.deck.cards.find((c) => c.id === props.queue[0]),
  )
  const done = createMemo(() => Math.max(0, props.total - props.queue.length))
  const nextDue = createMemo(() => nextDueAt(props.deck))

  return (
    <section aria-label={`Review ${props.deck.name}`}>
      <div class="mb-3 flex flex-wrap items-center gap-2 sm:gap-3">
        <button type="button" class={BTN} onClick={props.onBack}>
          Back to decks
        </button>
        <span class="text-foreground min-w-0 truncate text-sm font-medium">
          {props.deck.name}
        </span>
        <Show when={props.practice}>
          <span class="bg-muted text-muted-foreground rounded-md px-2 py-0.5 text-xs">
            Practice
          </span>
        </Show>
        <span
          class="text-muted-foreground ml-auto text-xs tabular-nums"
          data-testid="remaining"
          role="status"
          aria-live="polite"
        >
          {props.queue.length === 0
            ? 'Done'
            : `${done() + 1} of ${props.total} · ${props.queue.length} left`}
        </span>
      </div>
      <Show when={props.note}>
        <p
          class="text-muted-foreground mb-3 text-xs"
          role="status"
          data-testid="study-fallback-note"
        >
          {props.note}
        </p>
      </Show>
      <Show
        when={current()}
        keyed
        fallback={
          <div
            class="border-border bg-card rounded-xl border p-6 text-center"
            role="status"
          >
            <p class="text-foreground mb-2 text-sm font-medium">
              All caught up. Nothing else is due in this deck.
            </p>
            <Show when={nextDue()}>
              {(due) => (
                <p class="text-muted-foreground mb-4 text-sm">
                  Next card due in {formatDueIn(due())}.
                </p>
              )}
            </Show>
            <div class="flex flex-wrap justify-center gap-2">
              <button
                type="button"
                class={PRIMARY}
                onClick={props.onPracticeAll}
              >
                Review all anyway
              </button>
              <button type="button" class={BTN} onClick={props.onBack}>
                Back to decks
              </button>
            </div>
            <p class="text-muted-foreground mt-3 text-xs">
              Practice mode walks every card without changing due dates.
            </p>
          </div>
        }
      >
        {(c) => (
          <div
            class="border-border bg-card rounded-xl border p-4 sm:p-6"
            tabindex={-1}
            ref={props.cardRef}
            data-testid="review-card"
          >
            <p class="text-muted-foreground mb-1 text-xs uppercase">Question</p>
            <p
              class="text-foreground mb-4 text-lg break-words whitespace-pre-wrap"
              data-testid="card-q"
            >
              {c.q}
            </p>
            <Show
              when={props.flipped}
              fallback={
                <button
                  type="button"
                  class={PRIMARY}
                  onClick={props.onFlip}
                  data-testid="show-answer"
                >
                  Show answer
                </button>
              }
            >
              <p class="text-muted-foreground mb-1 text-xs uppercase">Answer</p>
              <p
                class="text-foreground mb-4 text-lg break-words whitespace-pre-wrap"
                data-testid="card-a"
              >
                {c.a}
              </p>
              <div class="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  class={BTN}
                  onClick={() => props.onGrade('again')}
                >
                  Again <kbd class="text-muted-foreground text-xs">1</kbd>
                </button>
                <button
                  type="button"
                  class={BTN}
                  onClick={() => props.onGrade('good')}
                >
                  Good <kbd class="text-muted-foreground text-xs">2</kbd>
                </button>
                <button
                  type="button"
                  class={BTN}
                  onClick={() => props.onGrade('easy')}
                >
                  Easy <kbd class="text-muted-foreground text-xs">3</kbd>
                </button>
              </div>
            </Show>
            <p class="text-muted-foreground mt-4 text-xs">
              Space flips the card. 1, 2, 3 grade it.
              <Show when={props.practice}>
                {' '}
                Practice grades do not reschedule cards.
              </Show>
            </p>
          </div>
        )}
      </Show>
    </section>
  )
}
