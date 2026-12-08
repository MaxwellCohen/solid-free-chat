import { For, Show } from 'solid-js'
import { Dynamic } from '@solidjs/web'
import { Computer, Moon, Sun } from './icons'
import { createDismissable } from './createDismissable'

import { useTheme } from '~/lib/theme-context'
import { ACCENTS, ACCENT_SWATCH } from '~/lib/theme-preference'
import type { ThemePreference } from '~/lib/theme-preference'

const OPTIONS: Array<{
  value: ThemePreference
  label: string
  short: string
  Icon: typeof Sun
}> = [
  { value: 'light', label: 'Light theme', short: 'Light', Icon: Sun },
  { value: 'dark', label: 'Dark theme', short: 'Dark', Icon: Moon },
  { value: 'system', label: 'Match system', short: 'System', Icon: Computer },
]

export default function ThemeSwitcher() {
  const theme = useTheme()
  const pop = createDismissable()
  const current = () =>
    OPTIONS.find((o) => o.value === theme.preference()) ?? OPTIONS[2]

  return (
    <div class="relative">
      <button
        ref={pop.triggerRef}
        type="button"
        aria-label="Appearance"
        aria-expanded={pop.open() ? 'true' : 'false'}
        aria-controls="appearance-menu"
        class="border-border bg-muted/50 text-foreground hover:bg-muted inline-flex h-9 items-center gap-1.5 rounded-lg border px-2 transition-colors"
        onClick={pop.toggle}
      >
        <Dynamic
          component={current().Icon}
          class="size-4 shrink-0"
          aria-hidden="true"
        />
        <span
          class="size-3 rounded-full"
          style={{ 'background-color': ACCENT_SWATCH[theme.accent()] }}
          aria-hidden="true"
        />
      </button>
      <Show when={pop.open()}>
        <div
          ref={pop.panelRef}
          id="appearance-menu"
          class="border-border bg-card text-card-foreground absolute top-full right-0 z-50 mt-2 w-64 rounded-lg border p-3 shadow-lg"
        >
          <p class="text-muted-foreground m-0 mb-2 text-xs font-medium">
            Theme
          </p>
          <div
            class="border-border bg-muted/50 grid grid-cols-3 rounded-lg border p-0.5"
            role="group"
            aria-label="Theme"
          >
            <For each={OPTIONS}>
              {(opt) => (
                <button
                  type="button"
                  class={[
                    'text-muted-foreground hover:text-foreground inline-flex flex-col items-center gap-1 rounded-md py-1.5 text-xs transition-colors',
                    {
                      'bg-background text-foreground shadow-sm':
                        theme.preference() === opt.value,
                    },
                  ]}
                  aria-label={opt.label}
                  aria-pressed={
                    theme.preference() === opt.value ? 'true' : 'false'
                  }
                  onClick={() => theme.setPreference(opt.value)}
                >
                  <opt.Icon class="size-4 shrink-0" aria-hidden="true" />
                  {opt.short}
                </button>
              )}
            </For>
          </div>
          <p class="text-muted-foreground m-0 mt-3 mb-2 text-xs font-medium">
            Accent
          </p>
          <div
            class="flex items-center justify-between px-0.5"
            role="group"
            aria-label="Accent color"
          >
            <For each={ACCENTS}>
              {(a) => (
                <button
                  type="button"
                  class={[
                    'size-6 rounded-full border transition-shadow',
                    theme.accent() === a
                      ? 'ring-foreground ring-offset-card ring-2 ring-offset-2'
                      : 'border-border',
                  ]}
                  style={{ 'background-color': ACCENT_SWATCH[a] }}
                  aria-label={`Accent: ${a}`}
                  aria-pressed={theme.accent() === a ? 'true' : 'false'}
                  onClick={() => theme.setAccent(a)}
                />
              )}
            </For>
          </div>
        </div>
      </Show>
    </div>
  )
}
