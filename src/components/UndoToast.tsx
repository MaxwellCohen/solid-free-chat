import { Show, createSignal, onCleanup } from 'solid-js'

type PendingUndo = { message: string; undo: () => void }

/**
 * One-slot undo: `offer()` after a destructive action shows a toast with an
 * Undo button for a few seconds. A newer offer replaces the older one.
 */
export function createUndo(ms = 8000) {
  const [pending, setPending] = createSignal<PendingUndo | null>(null)
  let timer: ReturnType<typeof setTimeout> | undefined
  const dismiss = () => {
    clearTimeout(timer)
    setPending(null)
  }
  onCleanup(() => clearTimeout(timer))
  return {
    pending,
    dismiss,
    offer(message: string, undo: () => void) {
      clearTimeout(timer)
      setPending({ message, undo })
      timer = setTimeout(() => setPending(null), ms)
    },
    run() {
      const p = pending()
      dismiss()
      p?.undo()
    },
  }
}

export function UndoToast(props: { undo: ReturnType<typeof createUndo> }) {
  return (
    <div
      class="pointer-events-none fixed inset-x-0 bottom-4 z-40 flex justify-center px-4"
      role="status"
      aria-live="polite"
    >
      <Show when={props.undo.pending()}>
        {(p) => (
          <div
            class="border-border bg-card text-card-foreground pointer-events-auto flex max-w-full items-center gap-3 rounded-xl border py-2 pr-2 pl-4 text-sm shadow-lg"
            data-testid="undo-toast"
          >
            <span class="min-w-0 truncate">{p().message}</span>
            <button
              type="button"
              class="text-primary hover:bg-muted min-h-9 shrink-0 rounded-lg px-3 font-medium"
              onClick={() => props.undo.run()}
            >
              Undo
            </button>
            <button
              type="button"
              class="text-muted-foreground hover:bg-muted hover:text-foreground min-h-9 shrink-0 rounded-lg px-2"
              aria-label="Dismiss"
              onClick={() => props.undo.dismiss()}
            >
              ✕
            </button>
          </div>
        )}
      </Show>
    </div>
  )
}
