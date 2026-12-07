import { For, Show, onSettled } from 'solid-js'
import { bindModalFocus } from '../../lib/modal-focus'
import { formatRelativeTime } from '../../lib/relative-time'
import { NEW_CHAT_TITLE } from '../../store/chat.store'
import type { TrashEntry } from '../../lib/chat-trash'

export function ChatAppTrashModal(props: {
  open: () => boolean
  entries: () => TrashEntry[]
  onRestore: (id: string) => void
  onDiscard: (id: string) => void
  onClose: () => void
}) {
  return (
    <Show when={props.open()}>
      <TrashDialog
        entries={props.entries}
        onRestore={props.onRestore}
        onDiscard={props.onDiscard}
        onClose={props.onClose}
      />
    </Show>
  )
}

function TrashDialog(props: {
  entries: () => TrashEntry[]
  onRestore: (id: string) => void
  onDiscard: (id: string) => void
  onClose: () => void
}) {
  let dialogEl: HTMLDivElement | undefined
  onSettled(() => bindModalFocus(dialogEl))

  return (
    <div
      class="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-4"
      role="presentation"
    >
      <button
        type="button"
        class="absolute inset-0 bg-black/50"
        aria-label="Close recently deleted"
        onClick={props.onClose}
      />
      <div
        ref={(el) => {
          dialogEl = el
        }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="trash-modal-title"
        tabindex="-1"
        class="border-border bg-card text-card-foreground relative z-10 flex max-h-[min(88dvh,36rem)] w-full max-w-lg flex-col gap-3 overflow-y-auto rounded-t-xl border p-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-lg sm:rounded-xl"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            props.onClose()
          }
        }}
      >
        <div class="flex items-start justify-between gap-3">
          <div>
            <h2 id="trash-modal-title" class="text-base font-semibold">
              Recently deleted
            </h2>
            <p class="text-muted-foreground mt-0.5 text-xs">
              Chats stay here for up to 7 days. Restore puts them back in the
              sidebar.
            </p>
          </div>
          <button
            type="button"
            class="text-muted-foreground hover:text-foreground rounded-md px-2 py-1 text-sm"
            onClick={props.onClose}
          >
            Close
          </button>
        </div>

        <Show
          when={props.entries().length > 0}
          fallback={
            <p
              class="text-muted-foreground py-8 text-center text-sm"
              role="status"
            >
              No deleted chats
            </p>
          }
        >
          <ul class="divide-border border-border divide-y rounded-lg border">
            <For each={props.entries()}>
              {(entry) => (
                <li class="flex flex-wrap items-center gap-2 px-3 py-2.5">
                  <div class="min-w-0 flex-1">
                    <p class="truncate text-sm font-medium">
                      {entry.conversation.title || NEW_CHAT_TITLE}
                    </p>
                    <p class="text-muted-foreground text-xs tabular-nums">
                      Deleted{' '}
                      <time datetime={new Date(entry.deletedAt).toISOString()}>
                        {formatRelativeTime(entry.deletedAt)}
                      </time>
                      {entry.messages.length > 0
                        ? ` · ${entry.messages.length} messages`
                        : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    class="border-border hover:bg-muted rounded-lg border px-2.5 py-1 text-xs font-medium"
                    onClick={() => props.onRestore(entry.conversation.id)}
                  >
                    Restore
                  </button>
                  <button
                    type="button"
                    class="text-destructive hover:bg-destructive/10 rounded-lg px-2.5 py-1 text-xs font-medium"
                    onClick={() => props.onDiscard(entry.conversation.id)}
                  >
                    Delete forever
                  </button>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </div>
    </div>
  )
}
