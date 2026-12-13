import { For, Show, createEffect, createSignal, onSettled } from 'solid-js'
import type { Accessor } from 'solid-js'
import type { UIMessage } from '@tanstack/ai-client'
import type { ContentPart } from '@tanstack/ai'
import {
  onScrollToMessage,
  peekPendingScroll,
} from '../../lib/scroll-to-message'
import { createVirtualizer } from '../../lib/create-virtualizer'
import type { VirtualItem, Virtualizer } from '../../lib/create-virtualizer'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  GitBranch,
  Pencil,
  Play,
  RotateCw,
  Square,
  Star,
  Trash,
  Volume2,
} from '../icons'
import {
  isSpeechSynthesisSupported,
  speak,
  speakingId,
  stopSpeaking,
} from '../../lib/speech'
import type { ChatUIMessage } from '../../store/chat.store'
import {
  formatReplyTokenLine,
  formatSpeedLine,
  endsThread,
  isContinuePromptMessage,
  messageToPlainText,
  userMessageToResendParts,
  withEditedText,
  hasAssistantOutput,
} from './chat-thread-utils'
import { MessageParts } from './ChatMessageParts'
import { STARTER_PROMPTS } from '../../lib/starter-prompts'
import {
  classifyChatError,
  retryButtonLabel,
  retryReadyAt,
  retryRemainingMs,
} from '../../lib/chat-error'

const MESSAGE_GAP_PX = 16
const ESTIMATED_MESSAGE_HEIGHT_PX = 96
const SCROLL_END_THRESHOLD_PX = 96

type ChatThreadMessageListProps = {
  messages: () => ChatUIMessage[]
  isLoading: () => boolean
  lastAssistantMessageIndex: () => number
  sessionTotalSuffix: () => string
  onResendUserMessage: (message: UIMessage, editedParts?: ContentPart[]) => void
  onRegenerateMessage: (message: UIMessage) => void
  onContinueMessage: (message: UIMessage) => void
  /** Identifies the selected model; a change lifts a rate-limit wait. */
  modelKey?: () => string
  onDeleteMessage: (message: UIMessage) => void
  onBranchMessage: (message: UIMessage) => void
  onOpenStudio: (text: string) => void
  onToggleBookmark: (message: UIMessage) => void
  onSwitchVariant: (message: UIMessage, index: number) => void
  failedUserMessage: () => UIMessage | null
  /** Seconds until the failed message is sent again by itself; 0 if not. */
  autoRetrySeconds?: () => number
  /** Name of another model the failed message can be sent to instead. */
  otherModelName?: () => string | undefined
  onTryOtherModel?: (message: UIMessage) => void
  error: () => Error | undefined
  onReconnectOpenRouter?: () => void
  onOpenPersonas?: () => void
  needsSignIn?: boolean
  providerName: string
  onPickStarter: (prompt: string, example?: string) => void
  focusedMessageId?: () => string | null
}

export function ChatThreadMessageList(props: ChatThreadMessageListProps) {
  let scrollContainerRef: HTMLDivElement | undefined

  const hasPendingScroll = peekPendingScroll()
  const virtualizer = createVirtualizer({
    get count() {
      return props.messages().length
    },
    getScrollElement: () => scrollContainerRef ?? null,
    estimateSize: () => ESTIMATED_MESSAGE_HEIGHT_PX,
    getItemKey: (index) => props.messages()[index]?.id ?? index,
    anchorTo: 'end',
    followOnAppend: false,
    scrollEndThreshold: SCROLL_END_THRESHOLD_PX,
    gap: MESSAGE_GAP_PX,
    overscan: 6,
  })

  onSettled(() => {
    const stop = onScrollToMessage((id) => {
      const index = props.messages().findIndex((m) => m.id === id)
      if (index === -1) return
      requestAnimationFrame(() =>
        virtualizer.scrollToIndex(index, { align: 'center' }),
      )
    })
    // A pending search jump replaces the default scroll-to-bottom.
    if (!hasPendingScroll) virtualizer.scrollToEnd()
    return stop
  })

  const [awayFromEnd, setAwayFromEnd] = createSignal(false)
  const [replyStatus, setReplyStatus] = createSignal('')
  const [retryNow, setRetryNow] = createSignal(Date.now())
  const [retryAt, setRetryAt] = createSignal<number | null>(null)
  createEffect(
    () => props.error(),
    (err) => {
      if (!err) {
        setRetryAt(null)
        return
      }
      const seconds = classifyChatError(err, {
        providerName: props.providerName,
      }).retryAfterSeconds
      const at = retryReadyAt(Date.now(), seconds)
      setRetryAt(at)
      setRetryNow(Date.now())
      if (at == null) return
      const id = setInterval(() => {
        setRetryNow(Date.now())
        if (Date.now() >= at) clearInterval(id)
      }, 1000)
      return () => clearInterval(id)
    },
  )
  // The wait belongs to the model that was rate limited; switching models is
  // the usual way out, so it must not stay locked.
  createEffect(
    () => props.modelKey?.(),
    (key, prev) => {
      if (prev !== undefined && key !== prev) setRetryAt(null)
    },
  )
  const retryWaitMs = () => retryRemainingMs(retryNow(), retryAt())

  function updateAwayFromEnd() {
    const el = scrollContainerRef
    if (!el) return
    setAwayFromEnd(
      el.scrollHeight - el.scrollTop - el.clientHeight >
        SCROLL_END_THRESHOLD_PX,
    )
  }

  // A growing reply moves the end away without firing a scroll event.
  createEffect(
    () => virtualizer.getTotalSize(),
    () => {
      requestAnimationFrame(updateAwayFromEnd)
    },
  )

  let wasLoading = false
  createEffect(
    () => props.isLoading(),
    (loading) => {
      if (wasLoading && !loading) setReplyStatus('Reply finished')
      else if (loading) setReplyStatus('')
      wasLoading = loading
    },
  )

  // When the user sends a message, pin it to the top so the reply fills the view.
  let prevCount = props.messages().length
  createEffect(
    () => props.messages().length,
    (count) => {
      const last = props.messages().at(count - 1)
      if (count > prevCount && last?.role === 'user') {
        requestAnimationFrame(() =>
          virtualizer.scrollToIndex(count - 1, { align: 'start' }),
        )
      }
      prevCount = count
    },
  )

  // Trailing space so the last user message can scroll to the top before the reply grows.
  const trailingSpace = () => {
    const total = virtualizer.getTotalSize()
    const count = props.messages().length
    let i = count - 1
    while (i >= 0 && props.messages()[i]?.role !== 'user') i--
    const start =
      i >= 0 ? virtualizer.measurementsCache.at(i)?.start : undefined
    if (start === undefined || !scrollContainerRef) return 0
    return Math.max(0, scrollContainerRef.clientHeight - 32 - (total - start))
  }

  return (
    <div class="flex min-h-0 flex-1 flex-col">
      <div class="relative min-h-0 flex-1">
        <div
          ref={(el) => {
            scrollContainerRef = el
          }}
          role="log"
          aria-label="Conversation"
          aria-live="polite"
          aria-busy={props.isLoading() ? 'true' : 'false'}
          onScroll={updateAwayFromEnd}
          class="h-full w-full overflow-y-auto px-3 py-4 group-data-[zen]/app:mx-auto group-data-[zen]/app:max-w-3xl group-data-[zen]/app:pt-12 sm:px-6"
        >
          <Show when={props.messages().length === 0 && !props.isLoading()}>
            <div class="mx-auto flex max-w-2xl flex-col items-center gap-4 py-8 text-center">
              <Show when={props.needsSignIn}>
                <section
                  class="border-border bg-card w-full rounded-xl border p-4 text-left"
                  aria-label="Get started"
                >
                  <h2 class="text-foreground text-base font-semibold tracking-tight">
                    Connect {props.providerName} to start chatting
                  </h2>
                  <p class="text-muted-foreground mt-2 text-sm">
                    {props.providerName === 'OpenRouter'
                      ? 'Sign in to try a free model, or add an API key for another provider.'
                      : 'Add your API key to use the selected model.'}
                  </p>
                  <button
                    type="button"
                    class="bg-primary text-primary-foreground mt-3 rounded-lg px-3 py-1.5 text-sm font-medium"
                    onClick={() => props.onReconnectOpenRouter?.()}
                  >
                    {props.providerName === 'OpenRouter'
                      ? 'Sign in with OpenRouter'
                      : `Connect ${props.providerName}`}
                  </button>
                  <p class="text-muted-foreground mt-3 text-xs">
                    Your draft stays here until you send it. Messages and
                    attachments go to the provider you choose.
                  </p>
                </section>
              </Show>
              <h2 class="text-foreground text-2xl font-semibold tracking-tight sm:text-3xl">
                How can I help today?
              </h2>
              <p class="text-muted-foreground text-sm">
                Pick a starting point for your draft, or try an example.
              </p>
              <div class="grid w-full gap-2 sm:grid-cols-2">
                <For each={STARTER_PROMPTS}>
                  {(starter) => (
                    <button
                      type="button"
                      class="border-border bg-card hover:border-primary/50 hover:bg-muted rounded-xl border p-4 text-left transition-colors"
                      onClick={() =>
                        props.onPickStarter(starter.prompt, starter.example)
                      }
                    >
                      <span class="text-foreground block text-sm font-medium">
                        {starter.title}
                      </span>
                      <span class="text-muted-foreground block text-xs">
                        {starter.description}
                      </span>
                    </button>
                  )}
                </For>
              </div>
              <Show when={props.onOpenPersonas}>
                <button
                  type="button"
                  class="text-muted-foreground hover:text-foreground text-sm underline"
                  onClick={() => props.onOpenPersonas?.()}
                >
                  Browse personas…
                </button>
              </Show>
            </div>
          </Show>
          <div
            class="relative w-full"
            style={{
              height: `${virtualizer.getTotalSize() + trailingSpace()}px`,
            }}
          >
            {/* Key by item key: the virtualizer re-creates item objects on every measure,
              and remounting would reset open <details> (e.g. Reasoning). */}
            <For
              each={virtualizer.getVirtualItems()}
              keyed={(item) => item.key}
            >
              {(virtualItem) => (
                <VirtualChatMessage
                  virtualItem={virtualItem}
                  virtualizer={virtualizer}
                  listProps={props}
                  retryWaitMs={retryWaitMs}
                />
              )}
            </For>
          </div>
        </div>
        <Show when={awayFromEnd() && props.messages().length > 0}>
          <button
            type="button"
            class="border-border bg-background hover:bg-muted absolute right-4 bottom-3 rounded-full border px-3 py-1 text-xs font-medium shadow-sm sm:right-8"
            onClick={() =>
              scrollContainerRef?.scrollTo({
                top: scrollContainerRef.scrollHeight,
                behavior: 'smooth',
              })
            }
          >
            Jump to latest
          </button>
        </Show>
      </div>
      <p class="sr-only" role="status" aria-live="polite">
        {replyStatus()}
      </p>
      <ErrorBanner props={props} retryWaitMs={retryWaitMs} />
    </div>
  )
}

function VirtualChatMessage(props: {
  virtualItem: Accessor<VirtualItem>
  virtualizer: Virtualizer<HTMLDivElement, Element>
  listProps: ChatThreadMessageListProps
  retryWaitMs: () => number
}) {
  // Read from the live messages list so streaming updates stay reactive
  // even though virtual items themselves do not change identity.
  const message = () => props.listProps.messages()[props.virtualItem().index]
  const [editing, setEditing] = createSignal(false)

  return (
    <Show when={message()}>
      {(msg) => (
        <article
          data-index={props.virtualItem().index}
          data-message-id={msg().id}
          ref={(el) => {
            // Solid assigns refs before the node is connected; defer measurement.
            queueMicrotask(() => props.virtualizer.measureElement(el))
          }}
          class={[
            'absolute top-0 left-0 flex w-full',
            {
              'justify-end': msg().role === 'user',
              'justify-start': msg().role !== 'user',
            },
          ]}
          style={{
            transform: `translateY(${props.virtualItem().start}px)`,
          }}
        >
          <div
            class={[
              'flex min-w-0 max-w-[min(100%,var(--chat-message-width,42rem))] flex-col gap-1',
              {
                'items-end': msg().role === 'user',
                'items-start': msg().role !== 'user',
              },
            ]}
          >
            <Show
              when={editing()}
              fallback={
                <Show
                  when={isContinuePromptMessage(msg())}
                  fallback={
                    <Show
                      when={
                        msg().role !== 'assistant' || hasAssistantOutput(msg())
                      }
                    >
                      <MessageBubble
                        message={msg()}
                        focused={
                          props.listProps.focusedMessageId?.() === msg().id
                        }
                      />
                    </Show>
                  }
                >
                  <p
                    data-testid="continue-notice"
                    class="text-muted-foreground px-1 py-0.5 text-center text-xs"
                    role="status"
                  >
                    Continued truncated reply
                  </p>
                </Show>
              }
            >
              <EditMessageForm
                message={msg()}
                onCancel={() => setEditing(false)}
                onSave={(text) => {
                  setEditing(false)
                  const parts = userMessageToResendParts(msg())
                  if (parts) {
                    void props.listProps.onResendUserMessage(
                      msg(),
                      withEditedText(parts, text),
                    )
                  }
                }}
              />
            </Show>
            <AssistantUsageLine
              message={msg()}
              isLastAssistantMessage={
                props.virtualItem().index ===
                props.listProps.lastAssistantMessageIndex()
              }
              sessionTotalSuffix={props.listProps.sessionTotalSuffix}
            />
            <Show
              when={
                !isContinuePromptMessage(msg()) &&
                (msg().role !== 'assistant' || hasAssistantOutput(msg()))
              }
            >
              <MessageActions
                message={msg()}
                isLastMessage={endsThread(
                  props.listProps.messages(),
                  props.virtualItem().index,
                )}
                isLastAssistant={
                  props.virtualItem().index ===
                  props.listProps.lastAssistantMessageIndex()
                }
                isLoading={props.listProps.isLoading}
                onEdit={() => setEditing(true)}
                onRegenerate={props.listProps.onRegenerateMessage}
                onContinue={props.listProps.onContinueMessage}
                onDelete={props.listProps.onDeleteMessage}
                onBranch={props.listProps.onBranchMessage}
                onOpenStudio={props.listProps.onOpenStudio}
                onToggleBookmark={props.listProps.onToggleBookmark}
                onSwitchVariant={props.listProps.onSwitchVariant}
              />
              <UserResendButton
                message={msg()}
                isLoading={props.listProps.isLoading}
                failedUserMessage={props.listProps.failedUserMessage}
                onResendUserMessage={props.listProps.onResendUserMessage}
                retryWaitMs={props.retryWaitMs}
              />
            </Show>
          </div>
        </article>
      )}
    </Show>
  )
}

function MessageBubble(props: { message: ChatUIMessage; focused?: boolean }) {
  return (
    <div
      data-message-focused={props.focused ? '' : undefined}
      class={[
        'chat-bubble max-w-full min-w-0 rounded-2xl px-3 py-2.5 text-sm [overflow-wrap:anywhere] shadow-sm sm:px-4 sm:py-3',
        {
          'ring-ring ring-offset-background ring-2 ring-offset-2':
            props.focused === true,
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
  )
}

function AssistantUsageLine(props: {
  message: ChatUIMessage
  isLastAssistantMessage: boolean
  sessionTotalSuffix: () => string
}) {
  const speedLine = () =>
    props.message.elapsedMs
      ? formatSpeedLine(
          props.message.elapsedMs,
          props.message.tokenUsage?.completionTokens,
        )
      : ''
  return (
    <>
      <Show when={props.message.role === 'assistant' && speedLine()}>
        {(line) => (
          <p
            data-usage-line
            data-speed-line
            class="text-muted-foreground max-w-full px-0.5 text-xs tabular-nums"
          >
            {line()}
          </p>
        )}
      </Show>
      <Show
        when={
          props.message.role === 'assistant' ? props.message.tokenUsage : false
        }
        keyed
      >
        {(usage) => (
          <p
            data-usage-line
            class="text-muted-foreground max-w-full px-0.5 text-xs tabular-nums"
            title="Context = prompt tokens for this reply. Chat total sums each API-reported run in this conversation."
          >
            {formatReplyTokenLine(usage)}
            {props.isLastAssistantMessage ? props.sessionTotalSuffix() : ''}
          </p>
        )}
      </Show>
    </>
  )
}

function UserResendButton(props: {
  message: ChatUIMessage
  isLoading: () => boolean
  failedUserMessage: () => UIMessage | null
  onResendUserMessage: (message: UIMessage, editedParts?: ContentPart[]) => void
  retryWaitMs: () => number
}) {
  const failed = () => props.failedUserMessage()?.id === props.message.id
  const waiting = () => props.retryWaitMs() > 0
  return (
    <Show
      when={
        props.message.role === 'user' &&
        userMessageToResendParts(props.message) !== null
      }
    >
      <button
        type="button"
        class="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-[11px] font-medium underline-offset-2 hover:underline disabled:pointer-events-none disabled:opacity-40"
        disabled={props.isLoading() || waiting()}
        aria-label={
          failed()
            ? waiting()
              ? retryButtonLabel(props.retryWaitMs())
              : 'Retry this failed message'
            : 'Resend this message'
        }
        onClick={() => void props.onResendUserMessage(props.message)}
      >
        <RotateCw class="size-3 shrink-0" aria-hidden="true" />
        {failed() ? retryButtonLabel(props.retryWaitMs()) : 'Resend'}
      </button>
    </Show>
  )
}

const ACTION_BUTTON_CLASS =
  'text-muted-foreground hover:text-foreground inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-[11px] font-medium underline-offset-2 hover:underline disabled:pointer-events-none disabled:opacity-40'

function MessageActions(props: {
  message: ChatUIMessage
  isLastMessage: boolean
  isLastAssistant: boolean
  isLoading: () => boolean
  onEdit: () => void
  onRegenerate: (message: UIMessage) => void
  onContinue: (message: UIMessage) => void
  onDelete: (message: UIMessage) => void
  onBranch: (message: UIMessage) => void
  onOpenStudio: (text: string) => void
  onToggleBookmark: (message: UIMessage) => void
  onSwitchVariant: (message: UIMessage, index: number) => void
}) {
  const [copied, setCopied] = createSignal(false)
  const text = () => messageToPlainText(props.message)

  async function copy() {
    try {
      await navigator.clipboard.writeText(text())
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // Clipboard unavailable (e.g. insecure context); ignore.
    }
  }

  return (
    <Show when={props.message.role !== 'system'}>
      <div class="flex max-w-full flex-wrap items-center gap-1">
        <Show when={text()}>
          <button
            type="button"
            class={ACTION_BUTTON_CLASS}
            aria-label="Copy message"
            onClick={() => void copy()}
          >
            <Show
              when={copied()}
              fallback={<Copy class="size-3 shrink-0" aria-hidden="true" />}
            >
              <Check class="size-3 shrink-0" aria-hidden="true" />
            </Show>
            {copied() ? 'Copied' : 'Copy'}
          </button>
          <Show when={props.message.role === 'assistant'}>
            <button
              type="button"
              class={ACTION_BUTTON_CLASS}
              disabled={props.isLoading()}
              onClick={() => props.onOpenStudio(text())}
              title="Edit a copy, preview Markdown, or download"
            >
              <Pencil class="size-3" aria-hidden="true" />
              Open in Studio
            </button>
          </Show>
        </Show>
        <Show
          when={
            props.message.role === 'user' &&
            userMessageToResendParts(props.message) !== null
          }
        >
          <button
            type="button"
            class={ACTION_BUTTON_CLASS}
            disabled={props.isLoading()}
            aria-label="Edit and resend this message"
            onClick={props.onEdit}
          >
            <Pencil class="size-3 shrink-0" aria-hidden="true" />
            Edit
          </button>
        </Show>
        <Show
          when={
            props.message.role === 'assistant' &&
            text() &&
            isSpeechSynthesisSupported()
          }
        >
          <button
            type="button"
            class={ACTION_BUTTON_CLASS}
            aria-label={
              speakingId() === props.message.id
                ? 'Stop reading aloud'
                : 'Read message aloud'
            }
            title={
              speakingId() === props.message.id
                ? 'Stop reading aloud'
                : 'Read aloud'
            }
            aria-pressed={speakingId() === props.message.id ? 'true' : 'false'}
            onClick={() =>
              speakingId() === props.message.id
                ? stopSpeaking()
                : speak(props.message.id, text())
            }
          >
            <Show
              when={speakingId() === props.message.id}
              fallback={<Volume2 class="size-3 shrink-0" aria-hidden="true" />}
            >
              <Square class="size-3 shrink-0" aria-hidden="true" />
            </Show>
            {speakingId() === props.message.id ? 'Stop' : 'Listen'}
          </button>
        </Show>
        <Show when={(props.message.variants?.length ?? 0) > 1}>
          <span
            class="text-muted-foreground inline-flex items-center text-[11px] tabular-nums"
            role="group"
            aria-label="Reply versions"
          >
            <button
              type="button"
              class={ACTION_BUTTON_CLASS}
              disabled={
                props.isLoading() || (props.message.variantIndex ?? 0) <= 0
              }
              aria-label="Previous version"
              onClick={() =>
                props.onSwitchVariant(
                  props.message,
                  (props.message.variantIndex ?? 0) - 1,
                )
              }
            >
              <ChevronLeft class="size-3" aria-hidden="true" />
            </button>
            <span data-testid="variant-position">
              {(props.message.variantIndex ?? 0) + 1}/
              {props.message.variants?.length ?? 0}
            </span>
            <button
              type="button"
              class={ACTION_BUTTON_CLASS}
              disabled={
                props.isLoading() ||
                (props.message.variantIndex ?? 0) >=
                  (props.message.variants?.length ?? 0) - 1
              }
              aria-label="Next version"
              onClick={() =>
                props.onSwitchVariant(
                  props.message,
                  (props.message.variantIndex ?? 0) + 1,
                )
              }
            >
              <ChevronRight class="size-3" aria-hidden="true" />
            </button>
          </span>
        </Show>
        <Show when={props.message.role === 'assistant'}>
          <button
            type="button"
            class={ACTION_BUTTON_CLASS}
            disabled={props.isLoading()}
            aria-label="Regenerate this response"
            onClick={() => void props.onRegenerate(props.message)}
          >
            <RotateCw class="size-3 shrink-0" aria-hidden="true" />
            Regenerate
          </button>
        </Show>
        <Show
          when={
            props.message.role === 'assistant' &&
            props.message.truncated === true &&
            props.isLastAssistant &&
            props.isLastMessage
          }
        >
          <button
            type="button"
            class={ACTION_BUTTON_CLASS}
            disabled={props.isLoading()}
            aria-label="Continue this truncated response"
            onClick={() => void props.onContinue(props.message)}
          >
            <Play class="size-3 shrink-0" aria-hidden="true" />
            Continue
          </button>
        </Show>
        <button
          type="button"
          class={ACTION_BUTTON_CLASS}
          aria-label={
            props.message.bookmarked ? 'Remove bookmark' : 'Bookmark message'
          }
          aria-pressed={props.message.bookmarked ? 'true' : 'false'}
          onClick={() => props.onToggleBookmark(props.message)}
        >
          <Star
            class={[
              'size-3 shrink-0',
              { 'fill-current': props.message.bookmarked === true },
            ]}
            aria-hidden="true"
          />
          {props.message.bookmarked ? 'Saved' : 'Save'}
        </button>
        <button
          type="button"
          class={ACTION_BUTTON_CLASS}
          disabled={props.isLoading()}
          aria-label="Branch into a new chat from this message"
          onClick={() => props.onBranch(props.message)}
        >
          <GitBranch class="size-3 shrink-0" aria-hidden="true" />
          Branch
        </button>
        <button
          type="button"
          class={ACTION_BUTTON_CLASS}
          disabled={props.isLoading()}
          aria-label="Delete this message"
          onClick={() => props.onDelete(props.message)}
        >
          <Trash class="size-3 shrink-0" aria-hidden="true" />
          Delete
        </button>
      </div>
    </Show>
  )
}

function EditMessageForm(props: {
  message: ChatUIMessage
  onSave: (text: string) => void
  onCancel: () => void
}) {
  const [value, setValue] = createSignal(messageToPlainText(props.message))
  const canSave = () =>
    value().trim() !== '' ||
    (userMessageToResendParts(props.message)?.some((p) => p.type !== 'text') ??
      false)

  return (
    <form
      class="flex w-full min-w-0 flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        if (canSave()) props.onSave(value().trim())
      }}
    >
      <textarea
        class="border-border bg-background text-foreground min-h-20 w-full rounded-xl border px-3 py-2 text-sm"
        aria-label="Edit message"
        value={value()}
        onInput={(e) => setValue(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            props.onCancel()
          }
        }}
        ref={(el) => queueMicrotask(() => el.focus())}
      />
      <div class="flex justify-end gap-2">
        <button
          type="button"
          class={ACTION_BUTTON_CLASS}
          onClick={props.onCancel}
        >
          Cancel
        </button>
        <button type="submit" class={ACTION_BUTTON_CLASS} disabled={!canSave()}>
          Save and resend
        </button>
      </div>
    </form>
  )
}

/** Errors where the same message may well work on a different model. */
const OTHER_MODEL_KINDS = new Set<string>([
  'busy',
  'rate-limit',
  'timeout',
  'stream',
])

function ErrorBanner(props: {
  props: ChatThreadMessageListProps
  retryWaitMs: () => number
}) {
  const btn =
    'border-destructive/30 hover:bg-destructive/10 rounded-lg border px-2.5 py-1 text-xs font-medium text-current disabled:pointer-events-none disabled:opacity-50'
  return (
    <Show when={props.props.error()} keyed>
      {(err) => {
        const info = () =>
          classifyChatError(err, {
            hasPartialResponse: hasAssistantOutput(
              props.props.messages().at(-1),
            ),
            providerName: props.props.providerName,
          })
        return (
          <div
            class="bg-destructive/10 text-destructive mx-3 mb-2 flex items-center justify-between gap-3 rounded-xl px-3 py-2 text-sm sm:mx-6"
            role="alert"
          >
            <span>
              <span class="font-medium">{info().title}.</span> {info().detail}
              <Show when={(props.props.autoRetrySeconds?.() ?? 0) > 0}>
                {' '}
                <span data-testid="chat-auto-retry">
                  Asking again in {props.props.autoRetrySeconds?.()}s…
                </span>
              </Show>
            </span>
            <span class="flex shrink-0 gap-2">
              <Show
                when={
                  info().needsReconnect && props.props.onReconnectOpenRouter
                }
              >
                <button
                  type="button"
                  class={btn}
                  onClick={() => props.props.onReconnectOpenRouter?.()}
                >
                  Reconnect {props.props.providerName}
                </button>
              </Show>
              <Show when={props.props.failedUserMessage()} keyed>
                {(message) => (
                  <button
                    type="button"
                    class={btn}
                    disabled={
                      props.props.isLoading() || props.retryWaitMs() > 0
                    }
                    onClick={() =>
                      void props.props.onResendUserMessage(message)
                    }
                  >
                    {retryButtonLabel(props.retryWaitMs())}
                  </button>
                )}
              </Show>
              <Show
                when={
                  OTHER_MODEL_KINDS.has(info().kind) &&
                  props.props.otherModelName?.() &&
                  props.props.failedUserMessage()
                }
              >
                <button
                  type="button"
                  class={btn}
                  data-testid="chat-try-other-model"
                  disabled={props.props.isLoading()}
                  onClick={() => {
                    const message = props.props.failedUserMessage()
                    if (message) props.props.onTryOtherModel?.(message)
                  }}
                >
                  Try {props.props.otherModelName?.()}
                </button>
              </Show>
            </span>
          </div>
        )
      }}
    </Show>
  )
}
