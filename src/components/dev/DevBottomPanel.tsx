import { For, Show } from 'solid-js'

import type { Snapshot } from '../../lib/dev-history'

export interface ConsoleEntry {
  level: string
  text: string
}

export type PanelTab = 'console' | 'errors' | 'history'

const levelClass = (level: string) =>
  level === 'error'
    ? 'text-destructive'
    : level === 'warn'
      ? 'text-yellow-600 dark:text-yellow-400'
      : 'text-foreground'

const TABS: { id: PanelTab; label: string }[] = [
  { id: 'console', label: 'Console' },
  { id: 'errors', label: 'Build errors' },
  { id: 'history', label: 'History' },
]

export function DevBottomPanel(props: {
  tab: PanelTab
  onTab: (t: PanelTab) => void
  consoleEntries: ConsoleEntry[]
  buildErrors: string[]
  history: Snapshot[]
  /** Restoring is blocked while the agent is editing files. */
  busy: boolean
  onRestore: (s: Snapshot) => void
  onClearConsole: () => void
}) {
  const tabClass = (t: PanelTab) => [
    'min-h-7 rounded px-2 py-1 text-xs font-medium',
    props.tab === t ? 'bg-muted text-foreground' : 'text-muted-foreground',
  ]
  const consoleErrors = () =>
    props.consoleEntries.filter((e) => e.level === 'error').length
  const badge = (t: PanelTab) =>
    t === 'errors'
      ? props.buildErrors.length
      : t === 'console'
        ? consoleErrors()
        : 0
  const onKeyDown = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    e.preventDefault()
    const i = TABS.findIndex((t) => t.id === props.tab)
    const next = TABS[(i + step + TABS.length) % TABS.length].id
    props.onTab(next)
    ;(e.currentTarget as HTMLElement)
      .querySelector<HTMLElement>(`[data-tab="${next}"]`)
      ?.focus()
  }
  return (
    <div class="border-border bg-card overflow-hidden rounded-xl border">
      <div
        class="border-border flex items-center gap-1 border-b p-1"
        role="tablist"
        aria-label="Output"
        onKeyDown={onKeyDown}
      >
        <For each={TABS}>
          {(t) => (
            <button
              type="button"
              role="tab"
              id={`dev-tab-${t.id}`}
              data-tab={t.id}
              aria-selected={props.tab === t.id ? 'true' : 'false'}
              aria-controls="dev-panel"
              tabindex={props.tab === t.id ? 0 : -1}
              class={tabClass(t.id)}
              onClick={() => props.onTab(t.id)}
            >
              {t.label}
              <Show when={badge(t.id) > 0}>
                <span
                  class="bg-destructive ml-1 rounded-full px-1.5 text-[10px] text-white"
                  aria-label={`${badge(t.id)} ${badge(t.id) === 1 ? 'error' : 'errors'}`}
                >
                  {badge(t.id)}
                </span>
              </Show>
            </button>
          )}
        </For>
        <Show when={props.tab === 'console' && props.consoleEntries.length > 0}>
          <button
            type="button"
            class="text-muted-foreground hover:text-foreground ml-auto min-h-7 rounded px-2 py-1 text-xs"
            onClick={props.onClearConsole}
          >
            Clear
          </button>
        </Show>
      </div>
      <div
        id="dev-panel"
        role="tabpanel"
        aria-labelledby={`dev-tab-${props.tab}`}
        tabindex={0}
        class="h-32 overflow-auto p-3 font-mono text-xs [overflow-wrap:anywhere] whitespace-pre-wrap"
      >
        <Show when={props.tab === 'console'}>
          <Show
            when={props.consoleEntries.length > 0}
            fallback={
              <span class="text-muted-foreground">
                Messages and errors from the preview show up here.
              </span>
            }
          >
            <For each={props.consoleEntries}>
              {(entry) => (
                <div class={levelClass(entry.level)}>
                  [{entry.level}] {entry.text}
                </div>
              )}
            </For>
          </Show>
        </Show>
        <Show when={props.tab === 'errors'}>
          <Show
            when={props.buildErrors.length > 0}
            fallback={
              <span class="text-muted-foreground">No build errors.</span>
            }
          >
            <ul class="text-destructive space-y-1">
              <For each={props.buildErrors}>{(e) => <li>{e}</li>}</For>
            </ul>
          </Show>
        </Show>
        <Show when={props.tab === 'history'}>
          <Show
            when={props.history.length > 0}
            fallback={
              <span class="text-muted-foreground">
                Before the agent, a template or a restore changes your files, a
                copy is kept here so you can go back.
              </span>
            }
          >
            <ul class="space-y-1">
              <For each={[...props.history].reverse()}>
                {(s) => (
                  <li class="flex items-center justify-between gap-2">
                    <span class="text-foreground min-w-0 truncate">
                      {new Date(s.at).toLocaleTimeString()} - {s.label}
                    </span>
                    <button
                      type="button"
                      class="border-border text-foreground min-h-7 shrink-0 rounded border px-2 py-0.5 disabled:opacity-50"
                      disabled={props.busy}
                      title={
                        props.busy ? 'Wait for the agent to finish' : undefined
                      }
                      aria-label={`Restore files from ${s.label}`}
                      onClick={() => props.onRestore(s)}
                    >
                      Restore
                    </button>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </Show>
      </div>
    </div>
  )
}
