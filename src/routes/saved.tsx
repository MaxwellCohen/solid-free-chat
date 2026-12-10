import { createFileRoute, Link, useNavigate } from '@tanstack/solid-router'
import { For, Show, createMemo, createSignal, onSettled } from 'solid-js'

import { MessageParts } from '../components/chat/ChatMessageParts'
import { Check, Copy, Star } from '../components/icons'
import {
  collectBookmarks,
  filterBookmarks,
  isLongSavedText,
} from '../lib/bookmarks'
import { UndoToast, createUndo } from '../components/UndoToast'
import type { SavedMessage } from '../lib/bookmarks'
import {
  loadChatStateAsync,
  persistChatStateAsync,
  startChatPersistence,
} from '../lib/chat-persistence'
import { requestScrollToMessage } from '../lib/scroll-to-message'
import { chatActions } from '../store/chat.store'
import { useChatStore } from '../store/chat.hooks'

export const Route = createFileRoute('/saved')({
  component: SavedPage,
  head: () => ({ meta: [{ title: 'Saved · Solid Free Chat' }] }),
})

const BTN =
  'text-muted-foreground hover:text-foreground hover:bg-muted inline-flex min-h-9 items-center gap-1 rounded-md px-2 text-xs font-medium'

function SavedCard(props: {
  item: SavedMessage
  onRemove: (item: SavedMessage) => void
}) {
  const navigate = useNavigate()
  const [copied, setCopied] = createSignal<'yes' | 'failed' | null>(null)
  const [expanded, setExpanded] = createSignal(false)
  const long = () => isLongSavedText(props.item.text)

  async function copy() {
    let ok = true
    try {
      await navigator.clipboard.writeText(props.item.text)
    } catch {
      ok = false
    }
    setCopied(ok ? 'yes' : 'failed')
    setTimeout(() => setCopied(null), 1500)
  }

  async function open() {
    chatActions.setCurrentConversationId(props.item.conversationId)
    // Flush so the chat page hydrates onto this conversation.
    await persistChatStateAsync()
    requestScrollToMessage(props.item.messageId)
    void navigate({ to: '/' })
  }

  return (
    <article
      class="border-border bg-card text-card-foreground rounded-xl border p-4"
      data-testid="saved-message"
    >
      <div class="text-muted-foreground mb-2 flex items-center justify-between gap-2 text-xs">
        <span class="truncate font-medium">{props.item.conversationTitle}</span>
        <span class="shrink-0 capitalize">{props.item.role}</span>
      </div>
      <div
        class={[
          'relative min-w-0 text-sm [overflow-wrap:anywhere]',
          { 'max-h-72 overflow-hidden': long() && !expanded() },
        ]}
        data-testid="saved-body"
      >
        <MessageParts message={props.item.message} />
        <Show when={long() && !expanded()}>
          <div
            class="from-card pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t to-transparent"
            aria-hidden="true"
          />
        </Show>
      </div>
      <div class="mt-3 -ml-2 flex flex-wrap items-center gap-1">
        <Show when={long()}>
          <button
            type="button"
            class={BTN}
            aria-expanded={expanded() ? 'true' : 'false'}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded() ? 'Show less' : 'Show more'}
          </button>
        </Show>
        <button type="button" class={BTN} onClick={() => void copy()}>
          <Show
            when={copied() === 'yes'}
            fallback={<Copy class="size-3" aria-hidden="true" />}
          >
            <Check class="size-3" aria-hidden="true" />
          </Show>
          <span aria-live="polite">
            {copied() === 'yes'
              ? 'Copied'
              : copied() === 'failed'
                ? 'Copy failed'
                : 'Copy'}
          </span>
        </button>
        <button type="button" class={BTN} onClick={() => void open()}>
          Open in chat
        </button>
        <button
          type="button"
          class={BTN}
          onClick={() => props.onRemove(props.item)}
        >
          <Star class="size-3 fill-current" aria-hidden="true" />
          Remove
        </button>
      </div>
    </article>
  )
}

function SavedPage() {
  const [loaded, setLoaded] = createSignal(false)
  const state = useChatStore()
  const items = createMemo(() => collectBookmarks(state()))
  const [query, setQuery] = createSignal('')
  const shown = createMemo(() => filterBookmarks(items(), query()))
  const undo = createUndo()

  const remove = (item: SavedMessage) => {
    chatActions.toggleMessageBookmark(item.conversationId, item.messageId)
    undo.offer('Removed from Saved.', () => {
      const still = collectBookmarks(state()).some(
        (b) => b.messageId === item.messageId,
      )
      if (!still)
        chatActions.toggleMessageBookmark(item.conversationId, item.messageId)
    })
  }

  onSettled(() => {
    let stop: (() => void) | undefined
    const life = { disposed: false }
    void (async () => {
      // Already hydrated when arriving from the chat page.
      if (chatActions.isEmpty()) {
        const saved = await loadChatStateAsync()
        if (saved) chatActions.hydrate(saved)
      }
      if (life.disposed) return
      stop = startChatPersistence()
      setLoaded(true)
    })()
    return () => {
      life.disposed = true
      stop?.()
    }
  })

  return (
    <main class="mx-auto max-w-3xl px-4 py-8">
      <h1 class="text-foreground mb-4 text-3xl font-bold tracking-tight">
        Saved messages
      </h1>
      <Show
        when={loaded()}
        fallback={
          <p class="text-muted-foreground text-sm" role="status">
            Loading saved messages…
          </p>
        }
      >
        <Show
          when={items().length > 0}
          fallback={
            <p class="text-muted-foreground">
              Nothing saved yet. Use the Save button under a message in{' '}
              <Link to="/" class="text-primary underline underline-offset-4">
                a chat
              </Link>
              .
            </p>
          }
        >
          <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
            <p
              class="text-muted-foreground m-0 text-sm"
              role="status"
              data-testid="saved-count"
            >
              {query().trim()
                ? `${shown().length} of ${items().length} saved`
                : `${items().length} saved`}
            </p>
            <Show when={items().length > 3}>
              <input
                type="search"
                aria-label="Filter saved messages"
                placeholder="Filter by text or chat name…"
                class="border-input bg-background text-foreground min-h-10 w-full rounded-lg border px-3 text-sm sm:w-72"
                value={query()}
                onInput={(e) => setQuery(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setQuery('')
                }}
              />
            </Show>
          </div>
          <Show
            when={shown().length > 0}
            fallback={
              <p class="text-muted-foreground text-sm">
                No saved message matches “{query().trim()}”.{' '}
                <button
                  type="button"
                  class="text-primary underline underline-offset-4"
                  onClick={() => setQuery('')}
                >
                  Clear filter
                </button>
              </p>
            }
          >
            <div class="space-y-3">
              <For each={shown()} keyed={false}>
                {(item) => <SavedCard item={item()} onRemove={remove} />}
              </For>
            </div>
          </Show>
        </Show>
      </Show>
      <UndoToast undo={undo} />
    </main>
  )
}
