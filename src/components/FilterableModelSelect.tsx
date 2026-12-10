import { For, Show, createMemo, createSignal, createUniqueId } from 'solid-js'
import type { ChatModelOption } from '../lib/chat-models'
import {
  MODEL_FILTER_MIN,
  filterModelOptions,
  modelOptionValue,
} from '../lib/model-filter'
import { getProvider } from '../lib/providers'

function defaultFormat(model: ChatModelOption): string {
  return `${getProvider(model.providerId).name}: ${model.name}`
}

/**
 * Model `<select>` with a text filter once the list is long.
 * The select stays a native control so keyboard and tests keep working.
 */
export function FilterableModelSelect(props: {
  label: string
  value: () => string
  onChange: (value: string) => void
  options: () => ChatModelOption[]
  disabled?: () => boolean
  format?: (model: ChatModelOption) => string
  /** First option with an empty value, e.g. "Choose model…". */
  placeholder?: string
  /** Replaces the list while models are loading. */
  pendingLabel?: () => string | null
  class?: string
  /** Visible caption; the select is named by it. */
  caption?: string
  wrapperClass?: string
}) {
  // Stable across server render and hydration, unlike a module counter.
  const captionId = `model-caption-${createUniqueId()}`
  const [query, setQuery] = createSignal('')
  const format = (model: ChatModelOption) =>
    props.format ? props.format(model) : defaultFormat(model)
  const pending = () => props.pendingLabel?.() ?? null
  const showFilter = () =>
    pending() == null && props.options().length > MODEL_FILTER_MIN
  const filtered = createMemo(() =>
    filterModelOptions(props.options(), query(), props.value() || undefined),
  )

  return (
    <div
      class={
        props.wrapperClass ??
        'flex min-w-0 flex-wrap items-center gap-1.5 sm:flex-nowrap'
      }
    >
      <Show when={props.caption}>
        <span id={captionId} class="shrink-0 whitespace-nowrap max-sm:sr-only">
          {props.caption}
        </span>
      </Show>
      <Show when={showFilter()}>
        <input
          type="search"
          aria-label={`Filter ${props.label}`}
          placeholder="Filter"
          autocomplete="off"
          class="border-input bg-background w-20 min-w-0 shrink rounded-lg border px-2 py-1.5 text-sm max-sm:order-last max-sm:w-full sm:w-24 sm:shrink-0"
          value={query()}
          disabled={props.disabled?.()}
          onInput={(e) => setQuery(e.currentTarget.value)}
        />
      </Show>
      <select
        aria-label={props.caption ? undefined : props.label}
        aria-labelledby={props.caption ? captionId : undefined}
        class={
          props.class ??
          'border-input bg-background min-w-[9rem] flex-1 rounded-lg border px-2 py-1.5 text-sm'
        }
        value={props.value()}
        disabled={props.disabled?.()}
        onChange={(e) => props.onChange(e.currentTarget.value)}
      >
        <Show
          when={pending()}
          fallback={
            <>
              <Show when={props.placeholder}>
                <option value="">{props.placeholder}</option>
              </Show>
              <For each={filtered().items}>
                {(model) => (
                  <option
                    value={modelOptionValue(model)}
                    // The list usually arrives after `value` was applied to the
                    // select, which would leave the first option showing.
                    selected={modelOptionValue(model) === props.value()}
                  >
                    {format(model)}
                  </option>
                )}
              </For>
              <Show when={query().trim() && filtered().items.length === 0}>
                <option value={props.value()} disabled>
                  No matching models
                </option>
              </Show>
            </>
          }
        >
          {(label) => <option value={props.value()}>{label()}</option>}
        </Show>
      </select>
    </div>
  )
}
