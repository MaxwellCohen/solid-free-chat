import {
  HeadContent,
  Link,
  Outlet,
  Scripts,
  createRootRouteWithContext,
} from '@tanstack/solid-router'
import '@fontsource/inter/400.css'

import { HydrationScript } from '@solidjs/web'
import { For, Loading, onSettled } from 'solid-js'

import Header from '../components/Header'
import OfflineBanner from '../components/OfflineBanner'
import { ThemeProvider } from '../lib/theme-context'
import { createThemeController } from '../lib/create-theme-controller'
import { THEME_INLINE_INIT_SCRIPT } from '../lib/theme-preference'
import { DISPLAY_INLINE_INIT_SCRIPT } from '../lib/display-prefs'
import { contentSecurityPolicy } from '../lib/content-security-policy'

// Plain import so dev SSR CSS aggregation includes Tailwind (`?url` is excluded).
import '../styles.css'
import '../styles/markdown-highlight.css'

// Dev skips the service worker so its caches never shadow Vite HMR.
// A tab left open across a deploy can ask for a lazy chunk that no longer
// exists. Reload once to pick up the new build (guarded against reload loops).
const CHUNK_RELOAD_SCRIPT = `addEventListener("vite:preloadError",function(){try{var k="solid-free-chat:chunk-reload",t=+sessionStorage.getItem(k)||0;if(Date.now()-t<30000)return;sessionStorage.setItem(k,String(Date.now()))}catch(e){return}location.reload()})`

const SERVICE_WORKER_REGISTER_SCRIPT = `if("serviceWorker"in navigator)addEventListener("load",function(){navigator.serviceWorker.register("/sw.js").catch(function(){})})`

export const Route = createRootRouteWithContext()({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      {
        name: 'viewport',
        content: 'width=device-width, initial-scale=1, viewport-fit=cover',
      },
      { title: 'Solid Free Chat' },
      {
        name: 'theme-color',
        content: '#ffffff',
        media: '(prefers-color-scheme: light)',
      },
      {
        name: 'theme-color',
        content: '#18181b',
        media: '(prefers-color-scheme: dark)',
      },
      // iOS "Add to Home Screen": launch full-screen with its own name.
      { name: 'mobile-web-app-capable', content: 'yes' },
      { name: 'apple-mobile-web-app-capable', content: 'yes' },
      { name: 'apple-mobile-web-app-title', content: 'Free Chat' },
      { name: 'apple-mobile-web-app-status-bar-style', content: 'default' },
    ],
    links: [
      { rel: 'icon', href: '/favicon.ico', sizes: '48x48' },
      { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
      { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
      { rel: 'manifest', href: '/manifest.webmanifest' },
    ],
  }),
  shellComponent: RootComponent,
  notFoundComponent: NotFound,
})

function NotFound() {
  const links = [
    { to: '/', label: 'Chat' },
    { to: '/arena', label: 'Arena' },
    { to: '/roundtable', label: 'Roundtable' },
    { to: '/study', label: 'Study' },
    { to: '/review', label: 'Review' },
    { to: '/gallery', label: 'Gallery' },
    { to: '/saved', label: 'Saved' },
    { to: '/about', label: 'About' },
  ] as const

  return (
    <main class="bg-background text-foreground mx-auto min-h-[calc(100dvh-3.5rem)] w-full max-w-2xl px-4 py-10 sm:py-14">
      <section class="flex flex-col gap-5">
        <div>
          <h1 class="text-foreground text-3xl font-bold tracking-tight">
            Page not found
          </h1>
          <p class="text-muted-foreground mt-2 text-base">
            That address is not a page in this app. Pick a destination below.
          </p>
        </div>
        <nav class="flex flex-wrap gap-2" aria-label="Main pages">
          <For each={links}>
            {(link) => (
              <Link
                to={link.to}
                class="border-border bg-card text-card-foreground hover:bg-muted inline-flex min-h-10 items-center rounded-lg border px-3 py-2 text-sm font-medium"
              >
                {link.label}
              </Link>
            )}
          </For>
        </nav>
      </section>
    </main>
  )
}

function RootComponent() {
  const theme = createThemeController()
  // Marks the page as interactive; e2e helpers wait for it before typing.
  onSettled(() => {
    document.documentElement.dataset.ready = 'true'
  })

  return (
    <html class={theme.htmlClass() || undefined} lang="en">
      <head>
        {/* First in <head> so it governs everything after it. */}
        <meta
          http-equiv="content-security-policy"
          content={contentSecurityPolicy()}
        />
        <script
          innerHTML={THEME_INLINE_INIT_SCRIPT + DISPLAY_INLINE_INIT_SCRIPT}
        />
        <HydrationScript />
        {import.meta.env.PROD && (
          <script innerHTML={SERVICE_WORKER_REGISTER_SCRIPT} />
        )}
        {import.meta.env.PROD && <script innerHTML={CHUNK_RELOAD_SCRIPT} />}
      </head>
      <body>
        <HeadContent />
        <Loading>
          <ThemeProvider value={theme}>
            <Header />
            <OfflineBanner />
            <Outlet />
          </ThemeProvider>
        </Loading>
        <Scripts />
      </body>
    </html>
  )
}
