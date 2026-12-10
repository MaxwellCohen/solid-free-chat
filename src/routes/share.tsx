import { For, Match, Show, Switch, createSignal, onSettled } from 'solid-js'
import { Link, createFileRoute, useNavigate } from '@tanstack/solid-router'
import { chatActions } from '../store/chat.store'
import type { ChatUIMessage } from '../store/chat.store'
import {
  loadChatStateAsync,
  persistChatStateAsync,
} from '../lib/chat-persistence'
import { messageToPlainText } from '../components/chat/chat-thread-utils'
import { decodeSharedChat, sharedChatToUIMessages } from '../lib/chat-share'
import type { SharedChatV1 } from '../lib/chat-share'
import { MessageParts } from '../components/chat/ChatMessageParts'

export const Route = createFileRoute('/share')({
  component: SharePage,
  head: () => ({
    meta: [{ title: 'Shared chat · Solid Free Chat' }],
  }),
})

type ShareViewState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; chat: SharedChatV1; messages: ChatUIMessage[] }

function SharePage() {
  const [view, setView] = createSignal<ShareViewState>({ status: 'loading' })

  onSettled(() => {
    if (typeof window === 'undefined') return
    void loadFromHash()
    const onHashChange = () => {
      void loadFromHash()
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  })

  let loadId = 0

  async function loadFromHash() {
    const id = ++loadId
    const hash = window.location.hash
    if (!hash || hash === '#' || hash === '#v1.') {
      setView({
        status: 'error',
        message: 'This share link is invalid or incomplete.',
      })
      return
    }
    const chat = await decodeSharedChat(hash)
    if (id !== loadId) return
    if (!chat) {
      setView({
        status: 'error',
        message: 'This share link is invalid or incomplete.',
      })
      return
    }
    setView({
      status: 'ready',
      chat,
      messages: sharedChatToUIMessages(chat),
    })
    if (chat.title.trim()) {
      document.title = `${chat.title.trim().slice(0, 80)} · Shared chat · Solid Free Chat`
    }
  }

  return (
    <main class="mx-auto flex w-full max-w-3xl flex-col px-3 py-6 sm:px-6 sm:py-10">
      <Switch>
        <Match when={view().status === 'loading'}>
          <p class="text-muted-foreground text-sm">Loading shared chat…</p>
        </Match>
        <Match when={view().status === 'error' ? view() : null} keyed>
          {(state) =>
            state.status === 'error' ? (
              <section class="border-border bg-card text-card-foreground rounded-2xl border p-6 shadow-sm">
                <h1 class="text-foreground mb-2 text-xl font-semibold tracking-tight">
                  Shared chat
                </h1>
                <p class="text-muted-foreground mb-4 text-sm" role="alert">
                  {state.message} Ask the sender to copy the link again; the
                  whole chat is stored in the link, so a cut-off link cannot be
                  opened.
                </p>
                <Link
                  to="/"
                  class="text-primary text-sm font-medium underline-offset-4 hover:underline"
                >
                  Back to chat
                </Link>
              </section>
            ) : null
          }
        </Match>
        <Match when={view().status === 'ready' ? view() : null} keyed>
          {(state) =>
            state.status === 'ready' ? (
              <SharedChatView chat={state.chat} messages={state.messages} />
            ) : null
          }
        </Match>
      </Switch>
    </main>
  )
}

function SharedChatView(props: {
  chat: SharedChatV1
  messages: ChatUIMessage[]
}) {
  const navigate = useNavigate()
  const [copied, setCopied] = createSignal<'yes' | 'failed' | null>(null)
  const [busy, setBusy] = createSignal(false)

  /** Saves a copy as a new chat on this device and opens it. */
  async function continueChat() {
    if (busy()) return
    setBusy(true)
    try {
      if (chatActions.isEmpty()) {
        const saved = await loadChatStateAsync()
        if (saved) chatActions.hydrate(saved)
      }
      const id = chatActions.createConversation()
      chatActions.setConversationMessages(id, props.messages)
      chatActions.renameConversation(id, props.chat.title)
      await persistChatStateAsync()
      void navigate({ to: '/' })
    } finally {
      setBusy(false)
    }
  }

  async function copyText() {
    const text = [
      `# ${props.chat.title}`,
      ...props.messages.map(
        (m) =>
          `${m.role === 'user' ? 'You' : m.role === 'assistant' ? 'Assistant' : 'System'}:\n${messageToPlainText(m)}`,
      ),
    ].join('\n\n')
    let ok = true
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      ok = false
    }
    setCopied(ok ? 'yes' : 'failed')
    setTimeout(() => setCopied(null), 1500)
  }

  const btn =
    'border-border text-foreground hover:bg-muted min-h-10 rounded-lg border px-3 text-sm font-medium disabled:opacity-50'

  return (
    <section class="flex min-h-0 flex-col gap-4">
      <div class="border-border bg-muted/40 rounded-xl border px-4 py-3">
        <p class="text-muted-foreground text-xs font-medium tracking-wide uppercase">
          Read-only shared chat
        </p>
        <h1 class="text-foreground mt-1 text-xl font-semibold tracking-tight [overflow-wrap:anywhere]">
          {props.chat.title}
        </h1>
        <p class="text-muted-foreground mt-1 truncate text-sm">
          Model: {props.chat.model} · {props.messages.length}{' '}
          {props.messages.length === 1 ? 'message' : 'messages'}
        </p>
        <div class="mt-3 flex flex-wrap items-center gap-2">
          <Show when={props.messages.length > 0}>
            <button
              type="button"
              class="bg-primary text-primary-foreground min-h-10 rounded-lg px-3 text-sm font-medium disabled:opacity-50"
              disabled={busy()}
              title="Saves a copy as a new chat on this device"
              onClick={() => void continueChat()}
            >
              Continue this chat
            </button>
            <button type="button" class={btn} onClick={() => void copyText()}>
              <span aria-live="polite">
                {copied() === 'yes'
                  ? 'Copied'
                  : copied() === 'failed'
                    ? 'Copy failed'
                    : 'Copy as text'}
              </span>
            </button>
          </Show>
          <Link
            to="/"
            class="text-primary inline-flex min-h-10 items-center px-1 text-sm font-medium underline-offset-4 hover:underline"
          >
            Open Solid Free Chat
          </Link>
        </div>
      </div>

      <div class="flex flex-col gap-4 pb-8">
        <Show
          when={props.messages.length > 0}
          fallback={
            <p class="text-muted-foreground text-sm">
              No messages in this share.
            </p>
          }
        >
          <For each={props.messages}>
            {(message) => <SharedMessageBubble message={message} />}
          </For>
        </Show>
      </div>
    </section>
  )
}

function SharedMessageBubble(props: { message: ChatUIMessage }) {
  return (
    <article
      class={[
        'flex w-full',
        {
          'justify-end': props.message.role === 'user',
          'justify-start': props.message.role !== 'user',
        },
      ]}
    >
      <div
        class={[
          'max-w-[min(100%,42rem)] min-w-0 rounded-2xl px-3 py-2.5 text-sm [overflow-wrap:anywhere] shadow-sm sm:px-4 sm:py-3',
          {
            'bg-[var(--primary)] text-[var(--primary-foreground)]':
              props.message.role === 'user',
            'border border-[var(--border)] bg-[var(--card)] text-[var(--card-foreground)]':
              props.message.role === 'assistant',
            'bg-[var(--muted)] text-[var(--muted-foreground)]':
              props.message.role === 'system',
          },
        ]}
      >
        <MessageParts message={props.message} />
      </div>
    </article>
  )
}
