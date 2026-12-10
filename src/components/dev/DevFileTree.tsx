import { For, Show, createSignal } from 'solid-js'

type NameForm = { mode: 'add' } | { mode: 'rename'; path: string }

const iconBtn =
  'text-muted-foreground hover:text-foreground flex min-h-7 min-w-7 items-center justify-center rounded'

export function DevFileTree(props: {
  paths: string[]
  selected: string
  modified: Set<string>
  onSelect: (p: string) => void
  /** Both return an error message to show, or nothing when the name was accepted. */
  onCreate: (name: string) => string | undefined
  onRename: (path: string, name: string) => string | undefined
  onDelete: (p: string) => void
}) {
  const [form, setForm] = createSignal<NameForm | undefined>()
  const [name, setName] = createSignal('')
  const [problem, setProblem] = createSignal('')
  let addButton: HTMLButtonElement | undefined

  const start = (next: NameForm) => {
    setForm(next)
    setName(next.mode === 'rename' ? next.path : '')
    setProblem('')
  }
  const cancel = () => {
    setForm(undefined)
    setProblem('')
    addButton?.focus()
  }
  const submit = (e: SubmitEvent) => {
    e.preventDefault()
    const f = form()
    if (!f) return
    const error =
      f.mode === 'add' ? props.onCreate(name()) : props.onRename(f.path, name())
    if (error) setProblem(error)
    else {
      setForm(undefined)
      setProblem('')
    }
  }

  return (
    <div class="border-border bg-muted/40 flex max-h-[32rem] flex-col overflow-auto border-r p-1 text-xs">
      <button
        ref={addButton}
        type="button"
        class="border-border text-foreground mb-1 min-h-7 rounded border px-2 py-1"
        aria-label="Add file"
        onClick={() => start({ mode: 'add' })}
      >
        + New file
      </button>
      <Show when={form()}>
        {(f) => (
          <form class="mb-1 space-y-1" onSubmit={submit}>
            <input
              ref={(el) =>
                queueMicrotask(() => {
                  el.focus()
                  el.select()
                })
              }
              type="text"
              class="border-input bg-background text-foreground w-full rounded border px-1.5 py-1 font-mono"
              aria-label={
                f().mode === 'add'
                  ? 'New file name'
                  : `New name for ${(f() as { path: string }).path}`
              }
              aria-invalid={problem() ? 'true' : 'false'}
              placeholder="src/util.js"
              autocomplete="off"
              autocapitalize="off"
              spellcheck={false}
              value={name()}
              onInput={(e) => {
                setName(e.currentTarget.value)
                setProblem('')
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  cancel()
                }
              }}
            />
            <Show when={problem()}>
              <p class="text-destructive break-words" role="alert">
                {problem()}
              </p>
            </Show>
            <div class="flex gap-1">
              <button
                type="submit"
                class="bg-primary text-primary-foreground min-h-7 flex-1 rounded px-2 py-1 font-medium"
              >
                {f().mode === 'add' ? 'Create' : 'Rename'}
              </button>
              <button
                type="button"
                class="border-border text-foreground min-h-7 flex-1 rounded border px-2 py-1"
                onClick={cancel}
              >
                Cancel
              </button>
            </div>
          </form>
        )}
      </Show>
      <ul>
        <For each={props.paths}>
          {(path) => (
            <li class="group flex items-center">
              <button
                type="button"
                class={[
                  'flex min-h-7 min-w-0 flex-1 items-center gap-1 rounded px-2 py-1 text-left',
                  props.selected === path
                    ? 'bg-muted text-foreground'
                    : 'text-muted-foreground',
                ]}
                aria-current={props.selected === path ? 'true' : undefined}
                title={path}
                onClick={() => props.onSelect(path)}
              >
                <span class="truncate">{path}</span>
                {props.modified.has(path) && (
                  <span
                    class="bg-primary size-1.5 shrink-0 rounded-full"
                    title="Changed since the last build"
                  />
                )}
              </button>
              <span
                class={[
                  'shrink-0 group-focus-within:flex group-hover:flex [@media(hover:none)]:flex',
                  props.selected === path ? 'flex' : 'hidden',
                ]}
              >
                <button
                  type="button"
                  class={iconBtn}
                  aria-label={`Rename ${path}`}
                  title="Rename"
                  onClick={() => start({ mode: 'rename', path })}
                >
                  ✎
                </button>
                <button
                  type="button"
                  class={`${iconBtn} hover:text-destructive`}
                  aria-label={`Delete ${path}`}
                  title="Delete"
                  onClick={() => props.onDelete(path)}
                >
                  ×
                </button>
              </span>
            </li>
          )}
        </For>
      </ul>
    </div>
  )
}
