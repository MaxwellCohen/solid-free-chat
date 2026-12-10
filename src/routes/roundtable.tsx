import { askConfirm } from '../lib/ask-dialog'
import { createFileRoute, useNavigate } from '@tanstack/solid-router'
import { For, Show, createEffect, createSignal, onSettled } from 'solid-js'
import type { UIMessage } from '@tanstack/ai-client'

import { ApiKeyNotice } from '../components/ApiKeyNotice'
import { MessageParts } from '../components/chat/ChatMessageParts'
import { FilterableModelSelect } from '../components/FilterableModelSelect'
import { chatActions } from '../store/chat.store'
import type { ChatUIMessage } from '../store/chat.store'
import { FREE_MODELS_ROUTER_ID } from '../lib/chat-models'
import type { ChatModelOption } from '../lib/chat-models'
import {
  loadChatStateAsync,
  persistChatStateAsync,
} from '../lib/chat-persistence'
import { hasAnyApiKey } from '../lib/connect-request'
import { streamModel } from '../lib/model-run'
import { loadAllModelOptions } from '../lib/model-options'
import { BUILT_IN_PERSONAS, loadCustomPersonas } from '../lib/personas'
import type { Persona } from '../lib/personas'
import {
  loadRoundtableDraft,
  roundtableDisabledReason,
  saveRoundtableDraft,
} from '../lib/roundtable-persist'
import type { RoundtableStarted } from '../lib/roundtable-persist'
import {
  MODERATOR,
  ROUNDTABLE_DEFAULT_ROUNDS,
  TURN_RESTART,
  ROUNDTABLE_MAX_PERSONAS,
  ROUNDTABLE_MAX_ROUNDS,
  ROUNDTABLE_MIN_PERSONAS,
  addModeratorTurn,
  clampRounds,
  roundQueue,
  runTurns,
  speakerName,
  transcriptToChat,
} from '../lib/roundtable'
import type { RoundtableRunner, RoundtableTurn } from '../lib/roundtable'

export const Route = createFileRoute('/roundtable')({
  component: Roundtable,
  head: () => ({
    meta: [{ title: 'Roundtable · Solid Free Chat' }],
  }),
})

const encode = (providerId: string, modelId: string) =>
  `${providerId}\n${modelId}`

const SCROLL_END_PX = 80

function makeRunner(providerId: string, modelId: string): RoundtableRunner {
  return async function* (req, signal, onNote) {
    for await (const ev of streamModel({
      target: { providerId, modelId },
      prompt: req.prompt,
      systemPrompt: req.system,
      signal,
      onNote,
      restartable: true,
    })) {
      if (ev.type === 'text') yield ev.delta
      else if (ev.type === 'restart') yield TURN_RESTART
    }
  }
}

function Roundtable() {
  const [options, setOptions] = createSignal<ChatModelOption[]>([])
  const [model, setModel] = createSignal('')
  const [custom, setCustom] = createSignal<Persona[]>([])
  const [picked, setPicked] = createSignal<string[]>([])
  const [topic, setTopic] = createSignal('')
  const [rounds, setRounds] = createSignal(ROUNDTABLE_DEFAULT_ROUNDS)
  const [started, setStarted] = createSignal<RoundtableStarted | null>(null)
  const [transcript, setTranscript] = createSignal<RoundtableTurn[]>([])
  const [remaining, setRemaining] = createSignal<number[]>([])
  const [pendingMod, setPendingMod] = createSignal<RoundtableTurn[]>([])
  const [interject, setInterject] = createSignal('')
  const [running, setRunning] = createSignal(false)
  const [hasKey, setHasKey] = createSignal(false)
  const [ready, setReady] = createSignal(false)
  const [capFlash, setCapFlash] = createSignal('')
  const [hydrated, setHydrated] = createSignal(false)
  const navigate = useNavigate()
  let abort: AbortController | undefined
  let seq = 0
  let logEl: HTMLElement | undefined
  let stickToBottom = true

  onSettled(() => {
    const d = loadRoundtableDraft()
    setTopic(d.topic)
    setPicked(d.picked)
    setRounds(d.rounds)
    setModel(d.model)
    setStarted(d.started)
    setTranscript(d.transcript)
    setRemaining(d.remaining)
    setCustom(loadCustomPersonas())
    setReady(true)
    setHasKey(hasAnyApiKey())
    setHydrated(true)
    void loadAllModelOptions().then((r) => {
      setOptions(r.options)
      setHasKey(hasAnyApiKey())
      setModel((m) =>
        m || !r.options[0]
          ? m
          : encode(r.options[0].providerId ?? 'openrouter', r.options[0].id),
      )
    })
  })

  const allPersonas = () => [...BUILT_IN_PERSONAS, ...custom()]
  const chosen = () =>
    picked()
      .map((id) => allPersonas().find((p) => p.id === id))
      .filter((p): p is Persona => !!p)
  const decoded = () => {
    const raw = model()
    const i = raw.indexOf('\n')
    return i < 0
      ? null
      : { providerId: raw.slice(0, i), modelId: raw.slice(i + 1) }
  }
  const disableReason = () =>
    roundtableDisabledReason({
      running: running(),
      topic: topic(),
      personaCount: chosen().length,
      hasModel: !!decoded(),
      minPersonas: ROUNDTABLE_MIN_PERSONAS,
    })
  const canStart = () => !running() && !disableReason() && hasKey()

  const toggle = (id: string) =>
    setPicked((p) => {
      if (p.includes(id)) {
        setCapFlash('')
        return p.filter((x) => x !== id)
      }
      if (p.length >= ROUNDTABLE_MAX_PERSONAS) {
        setCapFlash(`At most ${ROUNDTABLE_MAX_PERSONAS} personas.`)
        return p
      }
      setCapFlash('')
      return [...p, id]
    })

  const shown = () => [...transcript(), ...pendingMod()]
  const personasOf = () => started()?.personas ?? []

  createEffect(
    () => ({
      hydrated: hydrated(),
      topic: topic(),
      picked: picked(),
      rounds: rounds(),
      model: model(),
      started: started(),
      transcript: transcript(),
      remaining: remaining(),
    }),
    (d) => {
      if (!d.hydrated) return
      saveRoundtableDraft({
        topic: d.topic,
        picked: d.picked,
        rounds: d.rounds,
        model: d.model,
        started: d.started,
        transcript: d.transcript,
        remaining: d.remaining,
      })
    },
  )

  createEffect(
    () => {
      const turns = shown()
      return [turns.length, turns.at(-1)?.text, turns.at(-1)?.status] as const
    },
    () => {
      if (!stickToBottom || !logEl) return
      requestAnimationFrame(() => {
        const last = logEl?.querySelector(
          '[data-testid="roundtable-turn"]:last-child',
        )
        last?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      })
    },
  )

  const updateStick = () => {
    const dist =
      document.documentElement.scrollHeight -
      window.scrollY -
      window.innerHeight
    stickToBottom = dist < SCROLL_END_PX
  }

  onSettled(() => {
    window.addEventListener('scroll', updateStick, { passive: true })
    return () => {
      window.removeEventListener('scroll', updateStick)
      // Leaving the page stops the table (it is saved as stopped, and
      // Continue picks it up) instead of spending requests nobody sees.
      abort?.abort()
    }
  })

  const run = async (
    s: NonNullable<ReturnType<typeof started>>,
    base: RoundtableTurn[],
    queue: number[],
  ) => {
    if (queue.length === 0) return
    abort?.abort()
    const ac = new AbortController()
    abort = ac
    setRunning(true)
    setRemaining(queue)
    stickToBottom = true
    try {
      const res = await runTurns({
        topic: s.topic,
        personas: s.personas,
        transcript: base,
        queue,
        runner: makeRunner(s.providerId, s.modelId),
        target: { providerId: s.providerId, modelId: s.modelId },
        signal: ac.signal,
        onUpdate: setTranscript,
        // Kept current so leaving mid-run saves who is still to speak.
        onRemaining: setRemaining,
        inject: () => {
          const out = pendingMod()
          setPendingMod([])
          return out
        },
      })
      setRemaining(res.remaining)
    } finally {
      setRunning(false)
    }
  }

  const start = async () => {
    if (!canStart() || !decoded()) return
    if (started() && transcript().length > 0) {
      const ok = await askConfirm({
        title: 'Restart the roundtable?',
        body: 'The current transcript is cleared. This cannot be undone.',
        confirmLabel: 'Restart',
        danger: true,
      })
      if (!ok) return
    }
    const d = decoded()
    if (!canStart() || !d) return
    const personas = chosen()
    const s = { topic: topic().trim(), personas, ...d }
    setStarted(s)
    setTranscript([])
    setPendingMod([])
    stickToBottom = true
    void run(s, [], roundQueue(personas.length, rounds()))
  }

  const anotherRound = () => {
    const s = started()
    if (!s || running()) return
    const base = transcript().filter((t) => t.status !== 'error')
    setTranscript(base)
    stickToBottom = true
    void run(s, base, roundQueue(s.personas.length, 1))
  }

  // After Stop (or leaving the page): redo the cut-off turn, then the rest.
  const resume = () => {
    const s = started()
    if (!s || running()) return
    const turns = transcript().filter((t) => t.status !== 'error')
    const base = turns.at(-1)?.status === 'stopped' ? turns.slice(0, -1) : turns
    setTranscript(base)
    stickToBottom = true
    void run(s, base, remaining())
  }

  const retry = () => {
    const s = started()
    if (!s || running()) return
    const base = transcript().filter((t) => t.status !== 'error')
    setTranscript(base)
    stickToBottom = true
    void run(s, base, remaining())
  }

  // The model stayed busy: carry on from the failed turn with the Free
  // Models Router, and keep it picked for the rest of this roundtable.
  const tryRouter = () => {
    const s = started()
    if (!s || running()) return
    const next = { ...s, modelId: FREE_MODELS_ROUTER_ID }
    setStarted(next)
    setModel(encode(next.providerId, next.modelId))
    const base = transcript().filter((t) => t.status !== 'error')
    setTranscript(base)
    stickToBottom = true
    void run(next, base, remaining())
  }

  const send = () => {
    const text = interject().trim()
    if (!text || !started()) return
    const id = `rt-mod-${Date.now()}-${seq++}`
    if (running()) {
      setPendingMod((m) => addModeratorTurn(m, text, id))
    } else {
      setTranscript((t) => addModeratorTurn(t, text, id))
    }
    setInterject('')
  }

  const failed = () => transcript().find((t) => t.status === 'error')

  const saveAsChat = async () => {
    const s = started()
    if (!s || running()) return
    const saved = await loadChatStateAsync()
    if (saved) chatActions.hydrate(saved)
    const id = chatActions.createConversation()
    const now = new Date()
    const msgs: ChatUIMessage[] = transcriptToChat(
      s.topic,
      s.personas,
      transcript(),
    ).map((m, n) => ({
      id: `roundtable-${Date.now()}-${n}`,
      role: m.role,
      parts: [{ type: 'text', content: m.content }],
      createdAt: now,
    }))
    chatActions.setConversationMessages(id, msgs)
    chatActions.renameConversation(id, `Roundtable: ${s.topic}`.slice(0, 52))
    await persistChatStateAsync()
    void navigate({ to: '/' })
  }

  const asMessage = (t: RoundtableTurn): UIMessage => ({
    id: t.id,
    role: 'assistant',
    parts: [{ type: 'text', content: t.text }],
  })

  const onTopicKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      start()
    }
  }

  return (
    <main class="mx-auto max-w-3xl px-4 py-8">
      <h1 class="text-foreground mb-1 text-3xl font-bold tracking-tight">
        Roundtable
      </h1>
      <p class="text-muted-foreground mb-4 text-sm">
        Pick 2-4 personas and a topic. They take turns, one request at a time.
        Plain text, no tools.
      </p>

      <Show when={!hasKey()}>
        <ApiKeyNotice action="start a roundtable" />
      </Show>

      <Show
        when={hydrated()}
        fallback={
          <p class="text-muted-foreground mb-6 text-sm" role="status">
            Loading…
          </p>
        }
      >
        <section class="mb-6 space-y-3" aria-label="Roundtable setup">
          <textarea
            aria-label="Roundtable topic"
            class="border-border bg-card text-foreground min-h-20 w-full rounded-xl border p-3 text-sm"
            placeholder="A topic or question for the table…"
            value={topic()}
            disabled={running()}
            onInput={(e) => setTopic(e.currentTarget.value)}
            onKeyDown={onTopicKeyDown}
          />
          <fieldset class="mx-0 mb-0 min-w-0 border-0 p-0">
            <legend class="text-muted-foreground mb-1 text-xs">
              Personas ({picked().length}/{ROUNDTABLE_MAX_PERSONAS})
            </legend>
            <div class="flex flex-wrap gap-2">
              <For each={ready() ? allPersonas() : []}>
                {(p) => (
                  <button
                    type="button"
                    aria-pressed={picked().includes(p.id) ? 'true' : 'false'}
                    title={p.tagline}
                    disabled={
                      running() ||
                      (!picked().includes(p.id) &&
                        picked().length >= ROUNDTABLE_MAX_PERSONAS)
                    }
                    class="border-border text-foreground hover:bg-muted aria-pressed:border-primary aria-pressed:bg-muted max-w-full truncate rounded-full border px-3 py-1.5 text-sm disabled:opacity-50"
                    onClick={() => toggle(p.id)}
                  >
                    {p.emoji} {p.name}
                  </button>
                )}
              </For>
            </div>
            <Show when={capFlash()}>
              <p class="text-muted-foreground mt-1 text-xs" role="status">
                {capFlash()}
              </p>
            </Show>
          </fieldset>
          <div class="flex flex-wrap items-center gap-2">
            <FilterableModelSelect
              label="Roundtable model"
              placeholder="Choose model…"
              class="border-input bg-background max-w-full min-w-0 rounded-lg border px-2 py-1.5 text-sm"
              value={model}
              disabled={running}
              options={options}
              onChange={setModel}
            />
            <div class="text-muted-foreground flex items-center gap-1.5 text-sm">
              <span id="roundtable-rounds-label">Rounds</span>
              <input
                id="roundtable-rounds"
                type="number"
                aria-labelledby="roundtable-rounds-label"
                min="1"
                max={ROUNDTABLE_MAX_ROUNDS}
                class="border-input bg-background w-16 rounded-lg border px-2 py-1.5 text-sm"
                value={rounds()}
                disabled={running()}
                onChange={(e) =>
                  setRounds(clampRounds(Number(e.currentTarget.value)))
                }
              />
            </div>
            <button
              type="button"
              class="bg-primary text-primary-foreground rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-50"
              disabled={!canStart()}
              title={
                !hasKey()
                  ? 'Add an API key to start'
                  : (disableReason() ?? undefined)
              }
              aria-describedby={
                !canStart() && !running() ? 'roundtable-start-hint' : undefined
              }
              onClick={start}
            >
              {started() ? 'Restart' : 'Start'}
            </button>
            <button
              type="button"
              class="border-border text-foreground rounded-lg border px-4 py-2 text-sm font-medium disabled:opacity-50"
              disabled={!running()}
              onClick={() => abort?.abort()}
            >
              Stop
            </button>
          </div>
          <Show when={!running() && (!hasKey() || disableReason())}>
            <p
              id="roundtable-start-hint"
              class="text-muted-foreground text-xs"
              role="status"
            >
              {!hasKey() ? 'Add an API key to start.' : disableReason()}
            </p>
          </Show>
        </section>

        <Show when={started()}>
          <section
            ref={(el) => {
              logEl = el
            }}
            class="space-y-3"
            role="log"
            aria-label="Roundtable transcript"
            aria-live="polite"
          >
            <p class="text-muted-foreground text-sm">
              <span class="font-medium">Topic:</span> {started()!.topic}
            </p>
            <For each={shown()} keyed={false}>
              {(t) => {
                const persona = () =>
                  personasOf().find((p) => p.id === t().speaker)
                return (
                  <article
                    class="border-border bg-card flex min-w-0 gap-3 rounded-xl border p-3"
                    data-testid="roundtable-turn"
                    data-speaker={t().speaker}
                    data-status={t().status}
                  >
                    <span
                      class="bg-muted flex size-9 shrink-0 items-center justify-center rounded-full text-lg"
                      aria-hidden="true"
                    >
                      {t().speaker === MODERATOR ? '🎙️' : persona()?.emoji}
                    </span>
                    <div class="min-w-0 max-w-full flex-1 overflow-x-auto text-sm break-words [overflow-wrap:anywhere]">
                      <div class="text-foreground mb-1 flex flex-wrap items-center gap-2 font-medium">
                        {speakerName(t().speaker, personasOf())}
                        <Show when={t().status === 'running'}>
                          <span class="text-muted-foreground text-xs font-normal">
                            {t().note || 'Streaming…'}
                          </span>
                        </Show>
                        <Show when={t().status === 'stopped'}>
                          <span class="text-muted-foreground text-xs font-normal">
                            Stopped
                          </span>
                        </Show>
                      </div>
                      <Show when={t().text}>
                        <Show
                          when={t().speaker !== MODERATOR}
                          fallback={<p class="m-0 break-words">{t().text}</p>}
                        >
                          <MessageParts message={asMessage(t())} />
                        </Show>
                      </Show>
                      <Show when={t().error}>
                        <p class="text-destructive mt-1" role="alert">
                          {t().error}
                        </p>
                        <Show when={!running()}>
                          <button
                            type="button"
                            class="text-primary mt-1 text-sm underline-offset-4 hover:underline"
                            onClick={retry}
                          >
                            Retry
                          </button>
                          <Show when={t().canTryRouter}>
                            <button
                              type="button"
                              class="text-primary mt-1 ml-3 text-sm underline-offset-4 hover:underline"
                              data-testid="roundtable-try-router"
                              onClick={tryRouter}
                            >
                              Continue with Free Models Router
                            </button>
                          </Show>
                        </Show>
                      </Show>
                    </div>
                  </article>
                )
              }}
            </For>
          </section>

          <div class="mt-4 flex flex-col gap-2 sm:flex-row">
            <input
              aria-label="Moderator message"
              class="border-border bg-card text-foreground min-w-0 flex-1 rounded-lg border px-3 py-2 text-sm"
              placeholder="Interject as Moderator…"
              value={interject()}
              onInput={(e) => setInterject(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') send()
              }}
            />
            <div class="flex flex-wrap gap-2">
              <button
                type="button"
                class="border-border text-foreground rounded-lg border px-3 py-2 text-sm font-medium disabled:opacity-50"
                disabled={!interject().trim()}
                onClick={send}
              >
                Interject
              </button>
              <Show when={!running() && !failed() && remaining().length > 0}>
                <button
                  type="button"
                  class="bg-primary text-primary-foreground rounded-lg px-3 py-2 text-sm font-medium"
                  data-testid="roundtable-continue"
                  onClick={resume}
                >
                  Continue ({remaining().length}{' '}
                  {remaining().length === 1 ? 'turn' : 'turns'} left)
                </button>
              </Show>
              <button
                type="button"
                class="border-border text-foreground rounded-lg border px-3 py-2 text-sm font-medium disabled:opacity-50"
                disabled={running() || !!failed() || transcript().length === 0}
                onClick={anotherRound}
              >
                Another round
              </button>
              <button
                type="button"
                class="border-border text-foreground rounded-lg border px-3 py-2 text-sm font-medium disabled:opacity-50"
                disabled={running() || transcript().length === 0}
                onClick={() => void saveAsChat()}
              >
                Save as chat
              </button>
            </div>
          </div>
        </Show>
      </Show>
    </main>
  )
}
