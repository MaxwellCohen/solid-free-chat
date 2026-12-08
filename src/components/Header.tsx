import { Link, useLocation } from '@tanstack/solid-router'

import { For, Show, createSignal, onSettled } from 'solid-js'

import { ChevronDown, Download } from './icons'
import { createDismissable } from './createDismissable'
import ThemeSwitcher from './ThemeSwitcher'

type InstallPromptEvent = Event & {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

function InstallButton() {
  const [promptEvent, setPromptEvent] = createSignal<InstallPromptEvent | null>(
    null,
  )

  onSettled(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault()
      setPromptEvent(e as InstallPromptEvent)
    }
    const onInstalled = () => setPromptEvent(null)
    addEventListener('beforeinstallprompt', onPrompt)
    addEventListener('appinstalled', onInstalled)
    return () => {
      removeEventListener('beforeinstallprompt', onPrompt)
      removeEventListener('appinstalled', onInstalled)
    }
  })

  const install = async () => {
    const e = promptEvent()
    if (!e) return
    setPromptEvent(null)
    await e.prompt()
  }

  return (
    <Show when={promptEvent()}>
      <button
        type="button"
        class="border-border bg-muted/50 text-foreground hover:bg-muted inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-sm font-medium transition-colors"
        onClick={install}
      >
        <Download class="size-4" aria-hidden="true" />
        <span class="max-[419px]:sr-only">Install</span>
      </button>
    </Show>
  )
}

const NAV_LINKS = [
  { to: '/', label: 'Chat', primary: true },
  { to: '/review', label: 'Review', primary: true },
  { to: '/saved', label: 'Saved', primary: true },
  { to: '/arena', label: 'Arena', primary: true },
  { to: '/study', label: 'Study', primary: true },
  { to: '/roundtable', label: 'Roundtable', primary: true },
  { to: '/gallery', label: 'Gallery', primary: true },
  { to: '/insights', label: 'Insights', primary: false },
  { to: '/dev', label: 'Dev', primary: false },
  { to: '/about', label: 'About', primary: false },
] as const

const PRIMARY_LINKS = NAV_LINKS.filter((l) => l.primary)
const MORE_LINKS = NAV_LINKS.filter((l) => !l.primary)

const LINK_CLASS =
  'text-muted-foreground hover:text-foreground rounded-md px-2.5 py-1.5 no-underline transition-colors'
const ACTIVE_LINK_CLASS =
  'text-foreground bg-muted rounded-md px-2.5 py-1.5 no-underline transition-colors'

function MoreMenu() {
  const pop = createDismissable()
  const location = useLocation()
  const moreActive = () =>
    MORE_LINKS.some((l) => location().pathname.startsWith(l.to))

  return (
    <div class="relative">
      <button
        ref={pop.triggerRef}
        type="button"
        aria-expanded={pop.open() ? 'true' : 'false'}
        aria-controls="more-nav"
        class={[
          'hover:text-foreground inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 transition-colors',
          moreActive() ? 'text-foreground bg-muted' : 'text-muted-foreground',
        ]}
        onClick={pop.toggle}
      >
        More
        <ChevronDown
          class={[
            'size-3.5 transition-transform',
            { 'rotate-180': pop.open() },
          ]}
          aria-hidden="true"
        />
      </button>
      <Show when={pop.open()}>
        <div
          ref={pop.panelRef}
          id="more-nav"
          class="border-border bg-card absolute top-full right-0 z-50 mt-2 flex min-w-40 flex-col gap-0.5 rounded-lg border p-1 shadow-lg"
        >
          <For each={MORE_LINKS}>
            {(l) => (
              <Link
                to={l.to}
                class="text-muted-foreground hover:text-foreground hover:bg-muted rounded-md px-3 py-2 no-underline transition-colors"
                activeProps={{
                  class:
                    'text-foreground bg-muted rounded-md px-3 py-2 no-underline transition-colors',
                }}
                onClick={() => pop.close()}
              >
                {l.label}
              </Link>
            )}
          </For>
        </div>
      </Show>
    </div>
  )
}

function MobileMenu() {
  const pop = createDismissable()

  return (
    <div class="lg:hidden">
      <button
        ref={pop.triggerRef}
        type="button"
        aria-label="Menu"
        aria-expanded={pop.open() ? 'true' : 'false'}
        aria-controls="mobile-nav"
        class="border-border bg-muted/50 text-foreground hover:bg-muted inline-flex size-9 items-center justify-center rounded-lg border transition-colors"
        onClick={pop.toggle}
      >
        <svg
          viewBox="0 0 24 24"
          class="size-5"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          aria-hidden="true"
        >
          <path d="M4 7h16M4 12h16M4 17h16" />
        </svg>
      </button>
      <Show when={pop.open()}>
        <div
          ref={pop.panelRef}
          id="mobile-nav"
          class="border-border bg-card absolute inset-x-0 top-14 z-50 border-b shadow-lg"
        >
          <nav
            aria-label="Main"
            class="mx-auto grid max-w-6xl grid-cols-2 gap-1 p-3 text-base font-medium sm:grid-cols-3"
          >
            <For each={NAV_LINKS}>
              {(l) => (
                <Link
                  to={l.to}
                  class="text-muted-foreground hover:text-foreground hover:bg-muted rounded-md px-3 py-2.5 no-underline transition-colors"
                  activeProps={{
                    class:
                      'text-foreground bg-muted rounded-md px-3 py-2.5 no-underline transition-colors',
                  }}
                  activeOptions={{ exact: l.to === '/' }}
                  onClick={() => pop.close()}
                >
                  {l.label}
                </Link>
              )}
            </For>
          </nav>
        </div>
      </Show>
    </div>
  )
}

export default function Header() {
  return (
    <header class="border-border bg-card text-card-foreground in-data-[zen]:hidden sticky top-0 z-50 h-14 border-b shadow-sm">
      <div class="mx-auto flex h-full max-w-6xl flex-nowrap items-center gap-x-2 px-3 sm:gap-x-4 sm:px-4">
        <h2 class="m-0 shrink-0 text-base font-semibold tracking-tight">
          <Link
            to="/"
            class="text-foreground hover:text-primary inline-flex items-center gap-2 rounded-lg no-underline transition-colors"
          >
            <span
              class="bg-primary size-2 shrink-0 rounded-full"
              aria-hidden="true"
            ></span>
            <span class="max-[419px]:sr-only">Solid Free Chat</span>
          </Link>
        </h2>

        <nav
          aria-label="Primary"
          class="hidden min-w-0 flex-1 items-center justify-center gap-x-0.5 text-sm font-medium whitespace-nowrap lg:flex"
        >
          <For each={PRIMARY_LINKS}>
            {(l) => (
              <Link
                to={l.to}
                class={LINK_CLASS}
                activeProps={{ class: ACTIVE_LINK_CLASS }}
                activeOptions={{ exact: l.to === '/' }}
              >
                {l.label}
              </Link>
            )}
          </For>
          <MoreMenu />
        </nav>
        <div class="flex-1 lg:hidden" />

        <div class="flex shrink-0 items-center gap-2">
          <InstallButton />
          <ThemeSwitcher />
          <MobileMenu />
        </div>
      </div>
    </header>
  )
}
