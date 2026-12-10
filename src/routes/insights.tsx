import { createFileRoute, Link, useNavigate } from '@tanstack/solid-router'
import { For, Show, createSignal, onSettled } from 'solid-js'

import { ChartView } from '../components/chat/ChatVisuals'
import { computeInsights, formatDayKey, shortLabel } from '../lib/insights'
import type { Insights } from '../lib/insights'
import {
  loadChatStateAsync,
  persistChatStateAsync,
} from '../lib/chat-persistence'
import { chatActions, chatStore } from '../store/chat.store'
import { formatCost } from '../lib/usage-cost'

export const Route = createFileRoute('/insights')({
  component: InsightsPage,
  head: () => ({ meta: [{ title: 'Insights · Solid Free Chat' }] }),
})

function Stat(props: { label: string; value: string; note?: string }) {
  return (
    <div class="border-border bg-card text-card-foreground min-w-0 rounded-xl border p-4">
      <dt class="text-muted-foreground text-xs">{props.label}</dt>
      <dd class="text-foreground m-0 mt-1 text-2xl font-semibold [overflow-wrap:anywhere]">
        {props.value}
        <Show when={props.note}>
          <span class="text-muted-foreground block text-xs font-normal">
            {props.note}
          </span>
        </Show>
      </dd>
    </div>
  )
}

const days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`

function InsightsPage() {
  const [data, setData] = createSignal<Insights | null>(null)
  const [loaded, setLoaded] = createSignal(false)
  onSettled(() => {
    // Coming from Chat, the chats are already in memory and may be newer
    // than storage (saving waits a moment after each change).
    if (!chatActions.isEmpty()) {
      setData(computeInsights(chatStore.state))
      setLoaded(true)
      return
    }
    void loadChatStateAsync().then((state) => {
      setData(state ? computeInsights(state) : null)
      setLoaded(true)
    })
  })
  const nf = new Intl.NumberFormat()
  const navigate = useNavigate()

  async function openChat(id: string) {
    // The chat page shows whichever chat the saved state marks as current.
    if (chatActions.isEmpty()) {
      const saved = await loadChatStateAsync()
      if (saved) chatActions.hydrate(saved)
    }
    chatActions.setCurrentConversationId(id)
    await persistChatStateAsync()
    void navigate({ to: '/' })
  }

  return (
    <main class="mx-auto max-w-3xl px-4 py-8">
      <h1 class="text-foreground mb-1 text-3xl font-bold tracking-tight">
        Insights
      </h1>
      <p class="text-muted-foreground mb-4 text-sm">
        Numbers about your chats, worked out on this device. Chats in the trash
        are not counted.
      </p>
      <Show
        when={loaded()}
        fallback={
          <p class="text-muted-foreground text-sm" role="status">
            Loading your chats…
          </p>
        }
      >
        <Show
          when={data() && data()!.messages > 0 ? data() : null}
          fallback={
            <p class="text-muted-foreground">
              No conversations yet.{' '}
              <Link
                to="/"
                class="text-primary underline-offset-4 hover:underline"
              >
                Start a chat
              </Link>{' '}
              to see stats here. Everything is computed locally.
            </p>
          }
        >
          {(d) => (
            <div class="space-y-6">
              <dl class="m-0 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Stat label="Chats" value={nf.format(d().chats)} />
                <Stat label="Messages" value={nf.format(d().messages)} />
                <Stat label="Tokens" value={nf.format(d().tokens)} />
                <Stat
                  label="Cost"
                  value={d().cost > 0 ? formatCost(d().cost) : '$0.00 (free)'}
                />
                <Stat label="Active days" value={nf.format(d().activeDays)} />
                <Stat
                  label="Busiest day"
                  value={
                    d().busiestDay ? formatDayKey(d().busiestDay!.day) : '–'
                  }
                  note={
                    d().busiestDay
                      ? `${nf.format(d().busiestDay!.count)} messages`
                      : undefined
                  }
                />
                <Stat
                  label="Current streak"
                  value={days(d().currentStreak)}
                  note="days in a row with a message"
                />
                <Stat label="Longest streak" value={days(d().longestStreak)} />
              </dl>
              <ChartView
                spec={{
                  type: 'bar',
                  title: 'Messages per day (last 30 days)',
                  labels: d().perDay.map((p) => p.day.slice(5)),
                  datasets: [
                    { label: 'Messages', data: d().perDay.map((p) => p.count) },
                  ],
                }}
              />
              <Show when={d().topByTokens.length > 0}>
                <ChartView
                  spec={{
                    type: 'horizontal_bar',
                    title: 'Tokens per chat (top 8)',
                    labels: d().topByTokens.map((r) => shortLabel(r.title)),
                    datasets: [
                      {
                        label: 'Tokens',
                        data: d().topByTokens.map((r) => r.tokens),
                      },
                    ],
                  }}
                />
              </Show>
              <section class="border-border bg-card text-card-foreground rounded-xl border p-4">
                <h2 class="mb-2 text-sm font-medium">Longest chats</h2>
                <ol class="m-0 list-none space-y-1 p-0 text-sm">
                  <For each={d().longest}>
                    {(r) => (
                      <li>
                        <button
                          type="button"
                          class="hover:bg-muted -mx-2 flex min-h-10 w-[calc(100%+1rem)] items-center justify-between gap-3 rounded-lg px-2 text-left"
                          title={`Open “${r.title}” in chat`}
                          onClick={() => void openChat(r.id)}
                        >
                          <span class="text-primary truncate underline-offset-4 hover:underline">
                            {r.title}
                          </span>
                          <span class="text-muted-foreground shrink-0">
                            {nf.format(r.messages)}{' '}
                            {r.messages === 1 ? 'message' : 'messages'}
                          </span>
                        </button>
                      </li>
                    )}
                  </For>
                </ol>
              </section>
            </div>
          )}
        </Show>
      </Show>
    </main>
  )
}
