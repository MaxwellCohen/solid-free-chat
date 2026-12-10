import { askConfirm } from '../lib/ask-dialog'
import { createFileRoute, useNavigate } from '@tanstack/solid-router'
import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  onSettled,
} from 'solid-js'
import type { UIMessage } from '@tanstack/ai-client'

import { ApiKeyNotice } from '../components/ApiKeyNotice'
import { MessageParts } from '../components/chat/ChatMessageParts'
import { FilterableModelSelect } from '../components/FilterableModelSelect'
import { chatActions } from '../store/chat.store'
import type { ChatUIMessage } from '../store/chat.store'
import {
  ARENA_MAX_MODELS,
  isFinished,
  newColumn,
  normalizeTargets,
  runArena,
} from '../lib/arena'
import type { ArenaColumn, ArenaRunner, ArenaTarget } from '../lib/arena'
import {
  arenaDisabledReason,
  loadArenaDraft,
  saveArenaDraft,
} from '../lib/arena-persist'
import {
  clearArenaWins,
  leaderboard,
  loadArenaWins,
  recordArenaWin,
  undoArenaWin,
} from '../lib/arena-stats'
import type { ArenaWins } from '../lib/arena-stats'
import { FREE_MODELS_ROUTER_ID } from '../lib/chat-models'
import type { ChatModelOption } from '../lib/chat-models'
import {
  persistChatStateAsync,
  loadChatStateAsync,
} from '../lib/chat-persistence'
import { hasAnyApiKey } from '../lib/connect-request'
import { streamModel } from '../lib/model-run'
import { loadAllModelOptions } from '../lib/model-options'

export const Route = createFileRoute('/arena')({
  component: Arena,
  head: () => ({
    meta: [{ title: 'Arena · Solid Free Chat' }],
  }),
})

const STATUS_LABEL: Record<ArenaColumn['status'], string> = {
  idle: 'Ready',
  running: 'Streaming…',
  done: 'Done',
  error: 'Failed',
  'rate-limited': 'Rate limited',
  stopped: 'Stopped',
}

const runner: ArenaRunner = (target, prompt, signal, onNote) =>
  streamModel({ target, prompt, signal, onNote, restartable: true })

function Arena() {
  const [options, setOptions] = createSignal<ChatModelOption[]>([])
  const [picks, setPicks] = createSignal<string[]>(['', '', ''])
  const [prompt, setPrompt] = createSignal('')
  const [ranPrompt, setRanPrompt] = createSignal('')
  const [columns, setColumns] = createSignal<ArenaColumn[]>([])
  const [running, setRunning] = createSignal(false)
  const [hasKey, setHasKey] = createSignal(false)
  const [wins, setWins] = createSignal<ArenaWins>({})
  const [votedModelId, setVotedModelId] = createSignal<string | null>(null)
  const [voteFlash, setVoteFlash] = createSignal('')
  const [copiedIndex, setCopiedIndex] = createSignal<number | null>(null)
  const [hydrated, setHydrated] = createSignal(false)
  const navigate = useNavigate()
  let abort: AbortController | undefined

  const encode = (providerId: string, modelId: string) =>
    `${providerId}\n${modelId}`
  const decode = (raw: string): ArenaTarget | null => {
    const i = raw.indexOf('\n')
    return i < 0
      ? null
      : { providerId: raw.slice(0, i), modelId: raw.slice(i + 1) }
  }

  // Leaving the page stops the comparison (saved as stopped, with Retry)
  // instead of spending requests nobody sees.
  onSettled(() => () => abort?.abort())

  onSettled(() => {
    const d = loadArenaDraft()
    setPrompt(d.prompt)
    setPicks(d.picks)
    setRanPrompt(d.ranPrompt)
    setColumns(d.columns)
    setVotedModelId(d.votedModelId)
    setHasKey(hasAnyApiKey())
    setWins(loadArenaWins())
    setHydrated(true)
    void loadAllModelOptions().then((r) => {
      setOptions(r.options)
      setHasKey(hasAnyApiKey())
      setPicks((p) => {
        if (p.some(Boolean)) return p
        return p.map((v, i) =>
          v || i >= 2
            ? v
            : r.options[i]
              ? encode(r.options[i].providerId ?? 'openrouter', r.options[i].id)
              : '',
        )
      })
    })
  })

  createEffect(
    () => ({
      hydrated: hydrated(),
      prompt: prompt(),
      picks: picks(),
      ranPrompt: ranPrompt(),
      columns: columns(),
      votedModelId: votedModelId(),
    }),
    (d) => {
      if (!d.hydrated) return
      saveArenaDraft({
        prompt: d.prompt,
        picks: d.picks,
        ranPrompt: d.ranPrompt,
        columns: d.columns,
        votedModelId: d.votedModelId,
      })
    },
  )

  const targets = createMemo(() =>
    normalizeTargets(
      picks()
        .map(decode)
        .filter((t): t is ArenaTarget => t !== null),
    ),
  )
  const pickCount = () => picks().filter(Boolean).length
  const disableReason = () =>
    arenaDisabledReason({
      running: running(),
      prompt: prompt(),
      targetCount: targets().length,
      pickCount: pickCount(),
    })
  const canRun = () => !running() && !disableReason() && hasKey()
  const nameOf = (t: ArenaTarget) =>
    options().find(
      (o) =>
        o.id === t.modelId && (o.providerId ?? 'openrouter') === t.providerId,
    )?.name ?? t.modelId

  const start = async () => {
    if (!canRun()) return
    const ts = targets()
    abort?.abort()
    abort = new AbortController()
    setRanPrompt(prompt().trim())
    setVotedModelId(null)
    setVoteFlash('')
    setRunning(true)
    setColumns(ts.map(newColumn))
    try {
      await runArena({
        prompt: prompt().trim(),
        targets: ts,
        runner,
        signal: abort.signal,
        onUpdate: (i, col) =>
          setColumns((cs) => cs.map((c, j) => (j === i ? col : c))),
      })
    } finally {
      setRunning(false)
    }
  }

  const retryColumn = async (index: number, swap?: ArenaTarget) => {
    const col = columns()[index]
    if (running() || !col) return
    const target = swap ?? col.target
    const ac = new AbortController()
    abort = ac
    setRunning(true)
    setColumns((cs) =>
      cs.map((c, j) =>
        j === index ? { ...newColumn(target), status: 'running' as const } : c,
      ),
    )
    try {
      await runArena({
        prompt: ranPrompt() || prompt().trim(),
        targets: [target],
        runner,
        signal: ac.signal,
        onUpdate: (_i, c) =>
          setColumns((cs) => cs.map((x, j) => (j === index ? c : x))),
      })
    } finally {
      setRunning(false)
    }
  }

  const vote = (col: ArenaColumn) => {
    const id = col.target.modelId
    const prev = votedModelId()
    if (prev === id) {
      setWins(undoArenaWin(id))
      setVotedModelId(null)
      setVoteFlash('Vote undone')
      return
    }
    if (prev) setWins(undoArenaWin(prev))
    setWins(recordArenaWin(id))
    setVotedModelId(id)
    setVoteFlash(`Voted for ${nameOf(col.target)}`)
  }

  const copyAnswer = async (index: number, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedIndex(index)
      setTimeout(() => setCopiedIndex((i) => (i === index ? null : i)), 1500)
    } catch {
      /* ignore */
    }
  }

  const continueInChat = async (col: ArenaColumn) => {
    const saved = await loadChatStateAsync()
    if (saved) chatActions.hydrate(saved)
    const id = chatActions.createConversation()
    const now = new Date()
    const msg = (
      role: UIMessage['role'],
      content: string,
      n: number,
    ): ChatUIMessage => ({
      id: `arena-${Date.now()}-${n}`,
      role,
      parts: [{ type: 'text', content }],
      createdAt: now,
    })
    chatActions.setConversationMessages(id, [
      msg('user', ranPrompt(), 0),
      msg('assistant', col.text, 1),
    ])
    await persistChatStateAsync()
    void navigate({ to: '/' })
  }

  const asMessage = (text: string): UIMessage => ({
    id: 'arena-answer',
    role: 'assistant',
    parts: [{ type: 'text', content: text }],
  })

  const board = createMemo(() => leaderboard(wins(), 8))
  const nameForModelId = (modelId: string) =>
    options().find((o) => o.id === modelId)?.name ?? modelId

  const onPromptKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      void start()
    }
  }

  // A column whose model stayed busy can hand its turn to the Free Models
  // Router, unless the router is already one of the columns.
  const canTryRouter = (col: ArenaColumn) =>
    !!col.canTryRouter &&
    !running() &&
    !columns().some((c) => c.target.modelId === FREE_MODELS_ROUTER_ID)

  const canRetry = (col: ArenaColumn) =>
    isFinished(col.status) &&
    !running() &&
    (col.status === 'error' ||
      col.status === 'rate-limited' ||
      col.status === 'stopped')

  return (
    <main class="mx-auto max-w-6xl px-4 py-8">
      <h1 class="text-foreground mb-1 text-3xl font-bold tracking-tight">
        Arena
      </h1>
      <p class="text-muted-foreground mb-4 text-sm">
        Send one prompt to 2-3 free models at once and compare. Plain text, no
        tools.
      </p>

      <Show when={!hasKey()}>
        <ApiKeyNotice action="compare models" />
      </Show>

      <Show
        when={hydrated()}
        fallback={
          <p class="text-muted-foreground mb-6 text-sm" role="status">
            Loading…
          </p>
        }
      >
        <div class="mb-3 flex flex-wrap items-center gap-2">
          <For each={Array.from({ length: ARENA_MAX_MODELS }, (_, i) => i)}>
            {(i) => (
              <FilterableModelSelect
                label={`Arena model ${i + 1}`}
                placeholder={i < 2 ? 'Choose model…' : 'No third model'}
                class="border-input bg-background max-w-64 min-w-0 rounded-lg border px-2 py-1.5 text-sm"
                value={() => picks()[i]}
                options={options}
                onChange={(v) =>
                  setPicks((p) => p.map((x, j) => (j === i ? v : x)))
                }
              />
            )}
          </For>
        </div>

        <div class="mb-6 flex flex-col gap-2 sm:flex-row">
          <textarea
            aria-label="Arena prompt"
            class="border-border bg-card text-foreground min-h-24 flex-1 rounded-xl border p-3 text-sm"
            placeholder="Type one prompt to send to every model…"
            value={prompt()}
            onInput={(e) => setPrompt(e.currentTarget.value)}
            onKeyDown={onPromptKeyDown}
          />
          <div class="flex flex-col gap-2 sm:w-40">
            <button
              type="button"
              class="bg-primary text-primary-foreground rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-50"
              disabled={!canRun()}
              title={
                !hasKey()
                  ? 'Add an API key to compare'
                  : (disableReason() ?? undefined)
              }
              aria-describedby={
                !canRun() && !running() ? 'arena-run-hint' : undefined
              }
              onClick={() => void start()}
            >
              {running() ? 'Running…' : 'Compare'}
            </button>
            <button
              type="button"
              class="border-border text-foreground rounded-lg border px-4 py-2 text-sm font-medium disabled:opacity-50"
              disabled={!running()}
              onClick={() => abort?.abort()}
            >
              Stop all
            </button>
            <Show when={!running() && (!hasKey() || disableReason())}>
              <p
                id="arena-run-hint"
                class="text-muted-foreground text-xs"
                role="status"
              >
                {!hasKey() ? 'Add an API key to compare.' : disableReason()}
              </p>
            </Show>
          </div>
        </div>

        <Show when={voteFlash()}>
          <p class="text-muted-foreground mb-3 text-sm" role="status">
            {voteFlash()}
          </p>
        </Show>

        <Show when={columns().length > 0}>
          <div class="grid gap-4 md:grid-cols-2 lg:grid-cols-[repeat(auto-fit,minmax(18rem,1fr))]">
            <For each={columns()} keyed={false}>
              {(col, index) => (
                <section
                  class="border-border bg-card text-card-foreground flex min-w-0 flex-col rounded-xl border"
                  aria-label={`${nameOf(col().target)} answer`}
                >
                  <header class="border-border flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-2 text-xs">
                    <span class="text-foreground mr-auto truncate text-sm font-medium">
                      {nameOf(col().target)}
                    </span>
                    <span data-testid="arena-status">
                      {(col().status === 'running' && col().note) ||
                        STATUS_LABEL[col().status]}
                    </span>
                    <Show when={col().status !== 'idle'}>
                      <span>{(col().elapsedMs / 1000).toFixed(1)}s</span>
                    </Show>
                    <Show when={col().totalTokens}>
                      <span>{col().totalTokens} tokens</span>
                    </Show>
                  </header>
                  <div class="min-h-32 max-w-full flex-1 overflow-x-auto overflow-y-auto p-3 text-sm break-words [overflow-wrap:anywhere]">
                    <Show when={col().text}>
                      <MessageParts message={asMessage(col().text)} />
                    </Show>
                    <Show when={col().error}>
                      <p class="text-destructive mt-2" role="alert">
                        {col().error}
                      </p>
                    </Show>
                    <Show when={canRetry(col())}>
                      <button
                        type="button"
                        class="text-primary mt-1 text-sm underline-offset-4 hover:underline"
                        onClick={() => void retryColumn(index)}
                      >
                        Retry
                      </button>
                    </Show>
                    <Show when={canTryRouter(col())}>
                      <button
                        type="button"
                        class="text-primary mt-1 ml-3 text-sm underline-offset-4 hover:underline"
                        data-testid="arena-try-router"
                        onClick={() =>
                          void retryColumn(index, {
                            providerId: col().target.providerId,
                            modelId: FREE_MODELS_ROUTER_ID,
                          })
                        }
                      >
                        Try Free Models Router
                      </button>
                    </Show>
                  </div>
                  <footer class="border-border flex flex-wrap gap-2 border-t px-3 py-2">
                    <button
                      type="button"
                      class="border-border rounded-md border px-2.5 py-1 text-xs font-medium disabled:opacity-50"
                      disabled={!col().text || col().status === 'running'}
                      onClick={() => void copyAnswer(index, col().text)}
                    >
                      {copiedIndex() === index ? 'Copied' : 'Copy'}
                    </button>
                    <button
                      type="button"
                      class="border-border rounded-md border px-2.5 py-1 text-xs font-medium disabled:opacity-50"
                      disabled={!col().text || col().status === 'running'}
                      onClick={() => void continueInChat(col())}
                    >
                      Continue in chat
                    </button>
                    <button
                      type="button"
                      class="border-border rounded-md border px-2.5 py-1 text-xs font-medium disabled:opacity-50"
                      disabled={!col().text || col().status === 'running'}
                      aria-pressed={
                        votedModelId() === col().target.modelId
                          ? 'true'
                          : 'false'
                      }
                      onClick={() => vote(col())}
                    >
                      {votedModelId() === col().target.modelId
                        ? 'Undo vote'
                        : 'Vote best'}
                    </button>
                  </footer>
                </section>
              )}
            </For>
          </div>
        </Show>

        <Show when={board().length > 0}>
          <section
            class="border-border bg-card mt-8 rounded-xl border p-4"
            aria-label="Leaderboard"
          >
            <div class="mb-2 flex items-center justify-between gap-2">
              <h2 class="text-sm font-medium">Leaderboard</h2>
              <button
                type="button"
                class="text-muted-foreground hover:text-foreground text-xs underline-offset-4 hover:underline"
                onClick={async () => {
                  const ok = await askConfirm({
                    title: 'Clear the leaderboard?',
                    body: 'All arena votes are removed. This cannot be undone.',
                    confirmLabel: 'Clear',
                    danger: true,
                  })
                  if (!ok) return
                  clearArenaWins()
                  setWins({})
                  setVotedModelId(null)
                  setVoteFlash('')
                }}
              >
                Reset
              </button>
            </div>
            <ol class="space-y-1 text-sm">
              <For each={board()}>
                {(r) => (
                  <li class="flex justify-between gap-3">
                    <span class="truncate">{nameForModelId(r.modelId)}</span>
                    <span class="text-muted-foreground shrink-0">
                      {r.wins} {r.wins === 1 ? 'win' : 'wins'}
                    </span>
                  </li>
                )}
              </For>
            </ol>
          </section>
        </Show>
      </Show>
    </main>
  )
}
