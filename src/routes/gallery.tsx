import { createFileRoute } from '@tanstack/solid-router'
import { For, Show, createSignal, onCleanup, onSettled } from 'solid-js'

import { classifyChatError } from '../lib/chat-error'
import { FREE_MODELS_ROUTER_ID } from '../lib/chat-models'
import type { ChatModelOption } from '../lib/chat-models'
import {
  GALLERY_MAX_TOKENS,
  GALLERY_TEMPERATURE,
  createGallerySession,
  deleteGallerySession,
  galleryErrorText,
  gallerySessionTitle,
  loadGalleryDraft,
  loadGalleryLibrary,
  pruneEmptySessions,
  runGallery,
  saveGalleryDraft,
  saveGalleryLibrary,
  svgDataUrl,
  upsertGallerySession,
} from '../lib/gallery'
import type {
  GalleryItem,
  GalleryLibrary,
  GalleryRunner,
  GallerySession,
} from '../lib/gallery'
import { routerFallbackFor, streamModel } from '../lib/model-run'
import { loadAllModelOptions } from '../lib/model-options'
import { hasAnyApiKey } from '../lib/connect-request'
import { formatRelativeTime } from '../lib/relative-time'
import { ApiKeyNotice } from '../components/ApiKeyNotice'
import { FilterableModelSelect } from '../components/FilterableModelSelect'
import { UndoToast, createUndo } from '../components/UndoToast'
import { Trash } from '../components/icons'

export const Route = createFileRoute('/gallery')({
  component: Gallery,
  head: () => ({ meta: [{ title: 'Gallery · Solid Free Chat' }] }),
})

const encode = (providerId: string, modelId: string) =>
  `${providerId}\n${modelId}`

/**
 * Request fields that switch off (or minimise) hidden reasoning. Free
 * reasoning models can otherwise "think" for 30s+ before the first SVG byte.
 */
function noReasoningOptions(
  providerId: string,
): Record<string, unknown> | undefined {
  if (providerId === 'openrouter') return { reasoning: { effort: 'none' } }
  if (providerId === 'groq' || providerId === 'cerebras') {
    return { reasoning_effort: 'low' }
  }
  return undefined
}

/** Models that rejected the no-reasoning fields; don't send them again. */
const reasoningRejected = new Set<string>()

function makeRunner(providerId: string, modelId: string): GalleryRunner {
  const key = encode(providerId, modelId)
  return async function* (req, signal, onNote) {
    // Each picture is a fresh one-shot thread (no prior turns).
    const stream = (extra?: Record<string, unknown>) =>
      streamModel({
        target: { providerId, modelId },
        prompt: req.prompt,
        systemPrompt: req.system,
        temperature: GALLERY_TEMPERATURE,
        maxTokens: GALLERY_MAX_TOKENS,
        extraModelOptions: extra,
        signal,
        onNote,
      })
    const extra = reasoningRejected.has(key)
      ? undefined
      : noReasoningOptions(providerId)
    let sawText = false
    try {
      for await (const ev of stream(extra)) {
        if (ev.type !== 'text') continue
        sawText = true
        yield ev.delta
      }
      return
    } catch (e) {
      // Some models insist on reasoning (or don't know the field): retry plain.
      if (!extra || sawText || signal.aborted) throw e
      const kind = classifyChatError(e).kind
      if (kind === 'rate-limit' || kind === 'auth' || kind === 'credits') {
        throw e
      }
      reasoningRejected.add(key)
    }
    for await (const ev of stream()) {
      if (ev.type === 'text') yield ev.delta
    }
  }
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'picture'

function downloadSvg(item: GalleryItem) {
  const url = URL.createObjectURL(
    new Blob([item.svg], { type: 'image/svg+xml' }),
  )
  const a = document.createElement('a')
  a.href = url
  a.download = `${slug(item.title)}.svg`
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

const smallBtn =
  'border-border text-foreground hover:bg-muted min-h-9 min-w-0 flex-1 truncate rounded-md border px-1 text-xs'

const iconBtn =
  'border-border text-muted-foreground hover:bg-muted hover:text-foreground inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-md border'

const navBtn =
  'border-border text-foreground hover:bg-muted min-h-10 rounded-lg border px-4 text-sm font-medium aria-disabled:cursor-not-allowed aria-disabled:opacity-40 aria-disabled:hover:bg-transparent'

const ctlBtn =
  'border-border text-foreground hover:bg-muted min-h-10 rounded-lg border px-4 text-sm font-medium disabled:opacity-50 disabled:hover:bg-transparent'

const plural = (n: number) => `${n} ${n === 1 ? 'picture' : 'pictures'}`

const EMPTY_LIBRARY: GalleryLibrary = { sessions: [], currentId: null }

function Gallery() {
  const [options, setOptions] = createSignal<ChatModelOption[]>([])
  const [model, setModel] = createSignal('')
  const [prompt, setPrompt] = createSignal('')
  const [items, setItems] = createSignal<GalleryItem[]>([])
  const [library, setLibrary] = createSignal<GalleryLibrary>(EMPTY_LIBRARY)
  const [running, setRunning] = createSignal(false)
  const [status, setStatus] = createSignal('')
  const [notice, setNotice] = createSignal('')
  const [error, setError] = createSignal('')
  const [hasKey, setHasKey] = createSignal(true)
  const [viewingId, setViewingId] = createSignal<string | null>(null)
  const [copied, setCopied] = createSignal<{ id: string; ok: boolean } | null>(
    null,
  )
  const [ready, setReady] = createSignal(false)
  const undo = createUndo()
  let abort: AbortController | undefined
  // Finish: start no new pictures, draw the ones already started to the end.
  let finishCtl: AbortController | undefined
  const [finishing, setFinishing] = createSignal(false)
  let dialog: HTMLDialogElement | undefined
  let promptBox: HTMLTextAreaElement | undefined
  let persistTimer: ReturnType<typeof setTimeout> | undefined
  let unsaved: GalleryLibrary | undefined

  const save = (next: GalleryLibrary, debounce = false) => {
    clearTimeout(persistTimer)
    if (!debounce) {
      unsaved = undefined
      void saveGalleryLibrary(next)
      return
    }
    unsaved = next
    persistTimer = setTimeout(() => {
      unsaved = undefined
      void saveGalleryLibrary(next)
    }, 200)
  }

  const currentSession = (): GallerySession | undefined => {
    const lib = library()
    return lib.sessions.find((s) => s.id === lib.currentId)
  }

  const writePrompt = (value: string) => {
    setPrompt(value)
    saveGalleryDraft({ prompt: value, model: model() })
  }
  // After a run gave up on a busy or limited model: offer the router.
  const [routerOffer, setRouterOffer] = createSignal(false)
  const writeModel = (value: string) => {
    setRouterOffer(false)
    setModel(value)
    saveGalleryDraft({ prompt: prompt(), model: value })
  }

  const persist = (nextItems: GalleryItem[], nextPrompt = prompt()) => {
    const lib = library()
    const existing = lib.sessions.find((s) => s.id === lib.currentId)
    const theme = nextPrompt.trim() || existing?.prompt || ''
    const done = nextItems.filter((i) => i.status === 'done')
    // Nothing worth a thread yet.
    if (!existing && !theme && done.length === 0) return
    const session = existing
      ? {
          ...existing,
          prompt: theme,
          title: gallerySessionTitle(theme),
          items: done,
          updatedAt: Date.now(),
        }
      : { ...createGallerySession(theme), items: done }
    const next = upsertGallerySession(lib, session)
    setLibrary(next)
    save(next, true)
  }

  const update = (next: GalleryItem[]) => {
    setItems(next)
    persist(next)
  }

  /** Puts the page back exactly as it was before a destructive action. */
  const offerUndo = (message: string) => {
    const snapshot = { library: library(), items: items(), prompt: prompt() }
    undo.offer(message, () => {
      if (running()) return
      setLibrary(snapshot.library)
      setItems(snapshot.items)
      writePrompt(snapshot.prompt)
      save(snapshot.library)
      setNotice('Restored.')
    })
  }

  const show = (next: GalleryLibrary) => {
    setLibrary(next)
    const cur = next.sessions.find((s) => s.id === next.currentId)
    setItems(cur?.items ?? [])
    writePrompt(cur?.prompt ?? '')
    setError('')
    setNotice('')
    save(next)
  }

  const selectSession = (id: string) => {
    if (running()) return
    const lib = library()
    if (!lib.sessions.some((s) => s.id === id)) return
    show({ ...lib, currentId: id })
  }

  const newGallery = () => {
    if (running()) return
    // The thread itself is created on Start, so no empty rows pile up.
    show({ ...pruneEmptySessions(library()), currentId: null })
    promptBox?.focus()
  }

  const removeSession = (session: GallerySession) => {
    if (running()) return
    offerUndo(`Deleted “${session.title}”.`)
    show(deleteGallerySession(library(), session.id))
  }

  const clearPictures = () => {
    if (running() || items().length === 0) return
    offerUndo(`Cleared ${plural(items().length)}.`)
    update([])
    setError('')
    setNotice('')
  }

  const removePicture = (item: GalleryItem) => {
    if (running()) return
    if (dialog?.open) dialog.close()
    offerUndo(`Deleted “${item.title}”.`)
    update(items().filter((i) => i.id !== item.id))
  }

  onSettled(() => {
    const draft = loadGalleryDraft()
    if (draft.model) setModel(draft.model)
    void loadGalleryLibrary().then((lib) => {
      const next = pruneEmptySessions(lib)
      if (next !== lib) void saveGalleryLibrary(next)
      setLibrary(next)
      const cur = next.sessions.find((s) => s.id === next.currentId)
      setItems(cur?.items ?? [])
      // A theme typed last time (even if never started) wins over the saved one.
      setPrompt(draft.prompt || cur?.prompt || '')
      setReady(true)
    })
    setHasKey(hasAnyApiKey())
    void loadAllModelOptions().then((r) => {
      setOptions(r.options)
      setHasKey(hasAnyApiKey())
      const values = r.options.map((o) =>
        encode(o.providerId ?? 'openrouter', o.id),
      )
      setModel((m) => (m && values.includes(m) ? m : (values[0] ?? '')))
    })
  })
  const flush = () => {
    if (unsaved) save(unsaved)
  }
  onSettled(() => {
    window.addEventListener('pagehide', flush)
    return () => window.removeEventListener('pagehide', flush)
  })
  onCleanup(() => {
    abort?.abort()
    clearTimeout(persistTimer)
    // Leaving inside the debounce window must not drop the last pictures.
    if (unsaved) void saveGalleryLibrary(unsaved)
  })

  const decoded = () => {
    const raw = model()
    const i = raw.indexOf('\n')
    return i < 0
      ? null
      : { providerId: raw.slice(0, i), modelId: raw.slice(i + 1) }
  }
  const canStart = () =>
    ready() && !running() && !!prompt().trim() && !!decoded() && hasKey()
  const doneCount = () => items().filter((i) => i.status === 'done').length
  /** Start on a thread that already has pictures of this theme adds to it. */
  const continues = () => {
    const cur = currentSession()
    return doneCount() > 0 && (!cur?.prompt || cur.prompt === prompt().trim())
  }
  const hint = () => {
    if (finishing())
      return 'Finishing the pictures already started. Stop drops them.'
    if (running())
      return 'Drawing until you press Stop. Finish drawing completes the pictures already started and starts no new ones.'
    if (!hasKey()) return ''
    if (!prompt().trim()) return 'Type a theme to start.'
    if (!decoded()) return 'Choose a model to start.'
    if (doneCount() > 0 && !continues())
      return 'New theme: Start opens a new thread. Ctrl+Enter also starts.'
    return 'Draws four pictures at a time until you press Stop. Ctrl+Enter also starts.'
  }

  /** `pick` draws with that model now (a just-picked one is not read back yet). */
  const start = async (pick?: { providerId: string; modelId: string }) => {
    const d = pick ?? decoded()
    if (!canStart() || !d) return
    abort?.abort()
    const ac = new AbortController()
    abort = ac
    const fin = new AbortController()
    finishCtl = fin
    setFinishing(false)
    undo.dismiss()
    const theme = prompt().trim()
    const cur = currentSession()
    let baseItems = items()
    // Changing theme on a thread that already has pictures → new chat thread.
    if (cur && cur.prompt && cur.prompt !== theme && cur.items.length > 0) {
      const session = createGallerySession(theme)
      const next = upsertGallerySession(library(), session)
      setLibrary(next)
      baseItems = []
      setItems([])
      save(next)
    } else {
      persist(baseItems, theme)
    }
    setRunning(true)
    setError('')
    setRouterOffer(false)
    setNotice('')
    setStatus('Starting…')
    try {
      const res = await runGallery({
        prompt: theme,
        items: baseItems,
        runner: makeRunner(d.providerId, d.modelId),
        signal: ac.signal,
        finish: fin.signal,
        onUpdate: update,
        onStatus: setStatus,
      })
      if (res.error) {
        setError(res.error)
        setRouterOffer(routerFallbackFor(res.cause, d) !== null)
      } else if (ac.signal.aborted) setNotice('Stopped.')
      else if (fin.signal.aborted) setNotice('Finished.')
    } catch (e) {
      // Never end a run in silence: no pictures and no reason is the worst case.
      update(items().filter((i) => i.status === 'done'))
      setError(galleryErrorText(e))
    } finally {
      setRunning(false)
      setFinishing(false)
      setStatus('')
      // Write now: a reload right after Stop must not lose the last pictures.
      if (unsaved) save(unsaved)
    }
  }

  const copy = async (item: GalleryItem) => {
    let ok = true
    try {
      await navigator.clipboard.writeText(item.svg)
    } catch {
      ok = false
    }
    setCopied({ id: item.id, ok })
    setTimeout(() => setCopied((c) => (c?.id === item.id ? null : c)), 1500)
  }
  const copyLabel = (item: GalleryItem, idle: string) => {
    const c = copied()
    return c?.id === item.id ? (c.ok ? 'Copied' : 'Copy failed') : idle
  }

  const pictures = () => items().filter((i) => i.status === 'done')
  const viewIndex = () => pictures().findIndex((i) => i.id === viewingId())
  const viewing = () => pictures().find((i) => i.id === viewingId())
  const open = (item: GalleryItem) => {
    setViewingId(item.id)
    dialog?.showModal()
  }
  const step = (delta: number) => {
    const i = viewIndex()
    const next = i < 0 ? undefined : pictures().at(Math.max(0, i + delta))
    if (next) setViewingId(next.id)
  }
  let touchX = 0
  let touchY = 0

  return (
    <main class="mx-auto max-w-5xl px-4 py-8">
      <h1 class="text-foreground mb-1 text-3xl font-bold tracking-tight">
        Endless gallery
      </h1>
      <p class="text-muted-foreground mb-4 text-sm">
        Type a theme and a model draws picture after picture, each with a random
        twist, until you press Stop. Pictures are saved on this device.
      </p>

      <Show when={!hasKey()}>
        <ApiKeyNotice action="start the gallery" />
      </Show>

      <section class="mb-6 space-y-3" aria-label="Gallery setup">
        <textarea
          ref={(el) => (promptBox = el)}
          aria-label="Gallery prompt"
          class="border-border bg-card text-foreground min-h-20 w-full rounded-xl border p-3 text-sm"
          placeholder="A theme, e.g. lighthouses in a storm…"
          value={prompt()}
          disabled={running()}
          onInput={(e) => writePrompt(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault()
              void start()
            }
          }}
        />
        <div class="flex flex-wrap items-center gap-2">
          <FilterableModelSelect
            label="Gallery model"
            placeholder="Choose model…"
            class="border-input bg-background min-h-10 min-w-[9rem] flex-1 rounded-lg border px-2 py-2 text-sm sm:max-w-80"
            wrapperClass="flex w-full min-w-0 flex-wrap items-center gap-1.5 sm:w-auto sm:flex-nowrap"
            value={model}
            disabled={running}
            options={options}
            onChange={writeModel}
          />
          <Show
            when={running()}
            fallback={
              <button
                type="button"
                class="bg-primary text-primary-foreground min-h-10 rounded-lg px-5 text-sm font-medium disabled:opacity-50"
                disabled={!canStart()}
                aria-describedby="gallery-hint"
                onClick={() => void start()}
              >
                {continues() ? 'Continue' : 'Start'}
              </button>
            }
          >
            <button
              type="button"
              class="bg-primary text-primary-foreground min-h-10 rounded-lg px-5 text-sm font-medium"
              ref={(el) => queueMicrotask(() => el.focus())}
              aria-describedby="gallery-hint"
              onClick={() => abort?.abort()}
            >
              Stop
            </button>
            <button
              type="button"
              class={ctlBtn}
              aria-describedby="gallery-hint"
              disabled={finishing()}
              onClick={() => {
                setFinishing(true)
                finishCtl?.abort()
              }}
            >
              {finishing() ? 'Finishing…' : 'Finish drawing'}
            </button>
          </Show>
          <button
            type="button"
            class={ctlBtn}
            disabled={running() || (!currentSession() && !prompt())}
            onClick={newGallery}
          >
            New thread
          </button>
          <button
            type="button"
            class={ctlBtn}
            disabled={running() || items().length === 0}
            onClick={clearPictures}
          >
            Clear
          </button>
        </div>
        <p id="gallery-hint" class="text-muted-foreground m-0 text-xs">
          {hint()}
        </p>
      </section>

      <Show when={library().sessions.length > 0}>
        <section class="mb-6" aria-label="Previous gallery threads">
          <h2 class="text-foreground mb-2 text-sm font-medium">
            Threads ({library().sessions.length})
          </h2>
          <ul class="flex max-h-64 flex-col gap-1 overflow-y-auto">
            <For each={library().sessions}>
              {(s) => (
                <li class="flex items-stretch gap-1">
                  <button
                    type="button"
                    class="border-border hover:bg-muted aria-[current=true]:border-primary aria-[current=true]:bg-muted/60 min-h-11 min-w-0 flex-1 rounded-lg border px-3 py-2 text-left text-sm disabled:opacity-60"
                    aria-current={
                      s.id === library().currentId ? 'true' : undefined
                    }
                    disabled={running()}
                    onClick={() => selectSession(s.id)}
                  >
                    <span class="text-foreground block truncate font-medium">
                      {s.title || 'Untitled gallery'}
                    </span>
                    <span class="text-muted-foreground text-xs">
                      {plural(s.items.length)} ·{' '}
                      {formatRelativeTime(s.updatedAt)}
                    </span>
                  </button>
                  <button
                    type="button"
                    class="border-border text-muted-foreground hover:bg-muted hover:text-foreground min-h-11 shrink-0 rounded-lg border px-3 text-xs disabled:opacity-50"
                    aria-label={`Delete thread: ${s.title || 'gallery'}`}
                    disabled={running()}
                    onClick={() => removeSession(s)}
                  >
                    Delete
                  </button>
                </li>
              )}
            </For>
          </ul>
        </section>
      </Show>

      <p
        class="text-muted-foreground mb-3 text-sm"
        role="status"
        data-testid="gallery-status"
      >
        <Show
          when={running() || notice() || items().length > 0}
          fallback={
            <Show when={ready() && !error()}>
              Pictures show up here as they are drawn.
            </Show>
          }
        >
          <Show when={running() && status()}>{status()} · </Show>
          <Show when={!running() && notice()}>{notice()} </Show>
          {plural(doneCount())}
        </Show>
      </p>
      <Show when={error()}>
        <p
          class="border-destructive/40 text-destructive mb-3 rounded-lg border px-3 py-2 text-sm"
          role="alert"
        >
          {error()}
          <Show when={routerOffer() && !running()}>
            {' '}
            <button
              type="button"
              class="text-primary font-medium underline-offset-4 hover:underline"
              data-testid="gallery-try-router"
              onClick={() => {
                const d = decoded()
                if (!d) return
                const router = {
                  providerId: d.providerId,
                  modelId: FREE_MODELS_ROUTER_ID,
                }
                writeModel(encode(router.providerId, router.modelId))
                void start(router)
              }}
            >
              Draw with Free Models Router
            </button>
          </Show>
        </p>
      </Show>

      <ul
        class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4"
        aria-label="Gallery"
      >
        <For each={items()} keyed={false}>
          {(item) => (
            <li
              class="border-border bg-card overflow-hidden rounded-xl border"
              data-testid="gallery-item"
              data-status={item().status}
            >
              <Show
                when={item().svg}
                fallback={
                  <div class="bg-muted text-muted-foreground flex aspect-square animate-pulse items-center justify-center text-sm">
                    Drawing…
                  </div>
                }
              >
                <Show
                  when={item().status === 'done'}
                  fallback={
                    <div class="relative">
                      <img
                        class="aspect-square w-full object-contain opacity-70"
                        alt=""
                        src={svgDataUrl(item().svg)}
                      />
                      <p class="absolute inset-x-0 bottom-0 m-0 bg-black/50 px-2 py-1 text-center text-xs text-white">
                        Drawing…
                      </p>
                    </div>
                  }
                >
                  <button
                    type="button"
                    class="block w-full"
                    aria-label={`View ${item().title} full size`}
                    onClick={() => open(item())}
                  >
                    <img
                      class="aspect-square w-full object-contain"
                      loading="lazy"
                      alt={item().title}
                      src={svgDataUrl(item().svg)}
                    />
                  </button>
                  <p
                    class="text-foreground m-0 truncate px-2 pt-2 text-xs"
                    title={item().title}
                  >
                    {item().title}
                  </p>
                  <div class="flex gap-1 p-2">
                    <button
                      type="button"
                      class={`${smallBtn} flex-[1.6]`}
                      aria-label={`Download ${item().title}`}
                      onClick={() => downloadSvg(item())}
                    >
                      Download
                    </button>
                    <button
                      type="button"
                      class={smallBtn}
                      aria-label={`Copy SVG of ${item().title}`}
                      onClick={() => void copy(item())}
                    >
                      {copyLabel(item(), 'Copy')}
                    </button>
                    <button
                      type="button"
                      class={`${iconBtn} disabled:opacity-40`}
                      aria-label={`Delete ${item().title}`}
                      title={
                        running() ? 'Stop drawing to delete pictures' : 'Delete'
                      }
                      disabled={running()}
                      onClick={() => removePicture(item())}
                    >
                      <Trash class="size-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </Show>
              </Show>
            </li>
          )}
        </For>
      </ul>

      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- backdrop click, arrow keys and swipe; Escape closes natively */}
      <dialog
        ref={(el) => (dialog = el)}
        aria-label="Picture preview"
        class="border-border bg-card text-foreground m-auto max-h-[96dvh] max-w-[94vw] overflow-y-auto rounded-xl border p-4 backdrop:bg-black/60"
        onClose={() => setViewingId(null)}
        onClick={(e) => {
          if (e.target === e.currentTarget) dialog?.close()
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') step(-1)
          else if (e.key === 'ArrowRight') step(1)
        }}
        onTouchStart={(e) => {
          touchX = e.changedTouches[0].clientX
          touchY = e.changedTouches[0].clientY
        }}
        onTouchEnd={(e) => {
          const dx = e.changedTouches[0].clientX - touchX
          const dy = e.changedTouches[0].clientY - touchY
          if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5)
            step(dx < 0 ? 1 : -1)
        }}
      >
        <Show when={viewing()}>
          {(v) => (
            <div class="flex flex-col items-center gap-3">
              <img
                class="aspect-square w-[min(84vw,62dvh)] max-w-full object-contain"
                alt={v().title}
                src={svgDataUrl(v().svg)}
              />
              <p
                class="m-0 max-w-full truncate text-sm font-medium"
                aria-live="polite"
              >
                {v().title}
              </p>
              <div class="flex w-full items-center justify-between gap-2">
                <button
                  type="button"
                  class={navBtn}
                  aria-label="Previous picture"
                  aria-disabled={viewIndex() <= 0 ? 'true' : 'false'}
                  onClick={() => step(-1)}
                >
                  ‹<span class="max-sm:hidden"> Previous</span>
                </button>
                <span
                  class="text-muted-foreground text-xs"
                  data-testid="gallery-position"
                >
                  {viewIndex() + 1} / {pictures().length}
                </span>
                <button
                  type="button"
                  class={navBtn}
                  aria-label="Next picture"
                  aria-disabled={
                    viewIndex() >= pictures().length - 1 ? 'true' : 'false'
                  }
                  onClick={() => step(1)}
                >
                  <span class="max-sm:hidden">Next </span>›
                </button>
              </div>
              <div class="flex w-full flex-wrap justify-center gap-2">
                <button
                  type="button"
                  class={navBtn}
                  onClick={() => downloadSvg(v())}
                >
                  Download
                </button>
                <button
                  type="button"
                  class={navBtn}
                  onClick={() => void copy(v())}
                >
                  {copyLabel(v(), 'Copy SVG')}
                </button>
                <Show when={!running()}>
                  <button
                    type="button"
                    class={navBtn}
                    onClick={() => removePicture(v())}
                  >
                    Delete
                  </button>
                </Show>
                <button
                  type="button"
                  class={navBtn}
                  onClick={() => dialog?.close()}
                >
                  Close
                </button>
              </div>
            </div>
          )}
        </Show>
      </dialog>

      <UndoToast undo={undo} />
    </main>
  )
}
