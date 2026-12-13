import { For, Show, createSignal, onSettled } from 'solid-js'
import { renderMarkdownToHtml } from '../../lib/markdown'
import { downloadTextFile } from './chat-app-files'
import { Download, X } from '../icons'

export function ReplyStudio(props: {
  original: string
  onClose: () => void
  onInsert: (text: string) => void
}) {
  let dialog!: HTMLDialogElement
  const [text, setText] = createSignal(props.original)
  const [instruction, setInstruction] = createSignal('')
  const [view, setView] = createSignal<'Edit' | 'Preview' | 'Original'>('Edit')
  const [discarding, setDiscarding] = createSignal(false)
  const dirty = () => text() !== props.original
  const button =
    'rounded-lg px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-50'
  const close = () => {
    dialog.close()
    props.onClose()
  }
  const requestClose = () => {
    if (dirty()) setDiscarding(true)
    else close()
  }
  onSettled(() => {
    dialog.showModal()
    dialog.querySelector('textarea')?.focus()
  })

  return (
    <dialog
      ref={(el) => (dialog = el)}
      aria-labelledby="studio-title"
      class="bg-card text-foreground border-border m-auto h-dvh max-h-dvh w-full max-w-5xl border backdrop:bg-black/60 sm:h-[85dvh] sm:w-[94vw] sm:rounded-2xl sm:shadow-2xl"
      onCancel={(e) => {
        e.preventDefault()
        if (discarding()) setDiscarding(false)
        else requestClose()
      }}
      onPaste={(e) => e.stopPropagation()}
    >
      <div class="flex h-full flex-col">
        <header class="border-border flex items-center justify-between gap-2 border-b px-4 py-3 sm:px-6">
          <div>
            <h2 id="studio-title" class="font-semibold">
              Reply Studio
            </h2>
            <p class="text-muted-foreground text-xs">
              Editing a copy · Original reply unchanged
            </p>
          </div>
          <button
            type="button"
            aria-label="Close Studio"
            class={button}
            onClick={requestClose}
          >
            <X class="size-4" aria-hidden="true" />
          </button>
        </header>
        <div class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 sm:px-5">
          <div class="bg-muted inline-flex rounded-xl p-1">
            <For each={['Edit', 'Preview', 'Original'] as const}>
              {(mode) => (
                <button
                  type="button"
                  aria-pressed={view() === mode ? 'true' : 'false'}
                  class="rounded-lg px-3 py-1.5 text-sm aria-pressed:bg-background aria-pressed:shadow-sm"
                  onClick={() => setView(mode)}
                >
                  {mode}
                </button>
              )}
            </For>
          </div>
          <span class="text-muted-foreground text-xs tabular-nums">
            {(view() === 'Original' ? props.original : text()).match(/\S+/g)
              ?.length ?? 0}{' '}
            words
          </span>
        </div>
        <div class="bg-background border-border min-h-0 flex-1 overflow-auto border-y">
          <textarea
            hidden={view() !== 'Edit'}
            aria-label="Edit reply in Markdown"
            class="mx-auto h-full w-full resize-none p-5 font-mono text-sm leading-7 outline-offset-[-2px] sm:p-8"
            value={text()}
            onInput={(e) => setText(e.currentTarget.value)}
          />
          <Show when={view() !== 'Edit'}>
            <div
              class="chat-md mx-auto max-w-3xl p-5 break-words sm:p-8"
              innerHTML={renderMarkdownToHtml(
                view() === 'Original' ? props.original : text(),
              )}
            />
          </Show>
        </div>
        <Show when={!discarding()}>
          <div class="flex flex-wrap items-center gap-2 px-3 pt-3 text-sm sm:px-6">
            <span id="studio-step">Next step</span>
            <select
              aria-labelledby="studio-step"
              class="border-border bg-background min-w-0 flex-1 rounded-lg border px-2 py-2"
              onChange={(e) => setInstruction(e.currentTarget.value)}
            >
              <option value="">Use my draft as written</option>
              <option value="Make this more concise while preserving the key facts and my voice.">
                Make it shorter
              </option>
              <option value="Critique this draft. Identify weak assumptions, unsupported claims, and the most important improvements.">
                Challenge the argument
              </option>
              <option value="Turn this into an ordered action plan with dependencies and a concrete first step.">
                Build an action plan
              </option>
              <option value="Explain this to a beginner with one concrete example and minimal jargon.">
                Explain it simply
              </option>
            </select>
          </div>
        </Show>
        <footer class="flex flex-wrap items-center justify-between gap-2 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6">
          <Show
            when={discarding()}
            fallback={
              <>
                <button
                  type="button"
                  class={button + ' inline-flex items-center gap-2'}
                  disabled={!text().trim()}
                  onClick={() =>
                    downloadTextFile(
                      'reply.md',
                      text(),
                      'text/markdown;charset=utf-8',
                    )
                  }
                >
                  <Download class="size-4" aria-hidden="true" />
                  Save .md
                </button>
                <button
                  type="button"
                  class="bg-primary text-primary-foreground rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-50"
                  disabled={!text().trim()}
                  onClick={() => {
                    const draft = instruction()
                      ? `${instruction()}\n\n${text()}`
                      : text()
                    close()
                    props.onInsert(draft)
                  }}
                >
                  Add to composer
                </button>
              </>
            }
          >
            <span role="alert" class="text-sm">
              Discard your edits?
            </span>
            <div>
              <button
                type="button"
                class={button}
                onClick={() => setDiscarding(false)}
              >
                Keep editing
              </button>
              <button
                type="button"
                class={button + ' text-destructive'}
                onClick={close}
              >
                Discard
              </button>
            </div>
          </Show>
        </footer>
      </div>
    </dialog>
  )
}
