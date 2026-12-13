import { askConfirm } from '../../lib/ask-dialog'
import { classifyChatError } from '../../lib/chat-error'
import { modelErrorMessage, runModelText } from '../../lib/model-run'
import { queuePreview } from '../../lib/message-queue'
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onSettled,
  Show,
  untrack,
} from 'solid-js'
import { stream } from '@tanstack/ai-client'
import type { UIMessage } from '@tanstack/ai-client'
import {
  startBackgroundKeepalive,
  stopBackgroundKeepalive,
} from '../../lib/background-keepalive'
import { useChat } from '../../lib/use-chat'
import { clearDraft, loadDraft, saveDraft } from '../../lib/chat-drafts'
import type { ChatDraft } from '../../lib/chat-drafts'
import type { ContentPart, StreamChunk } from '@tanstack/ai'
import { getProvider } from '../../lib/providers'
import { describeWait } from '../../lib/harness/request-pool'
import { runAgent } from '../../lib/harness/run-agent-lazy'
import {
  FOLLOW_UP_SYSTEM_PROMPT,
  buildFollowUpMessages,
  parseFollowUps,
} from '../../lib/follow-ups'
import {
  AUTO_TITLE_SYSTEM_PROMPT,
  buildAutoTitleMessages,
  parseAutoTitle,
  readSmartTitles,
  shouldGenerateTitle,
} from '../../lib/auto-title'
import { createEnabledTools } from '../../lib/harness/tools'
import {
  modelSupportsDocumentInput,
  modelSupportsImageInput,
} from '../../lib/chat-models'
import {
  computeUsageCost,
  formatCost,
  isOverThreshold,
  loadCostThreshold,
  onCostThresholdChange,
} from '../../lib/usage-cost'
import type { ModelPricing } from '../../lib/usage-cost'
import { composeSystemPrompt } from '../../lib/compose-system-prompt'
import { composeProjectContext, findProject } from '../../lib/chat-projects'
import {
  attachElapsedToLastAssistantMessage,
  attachTokenUsageToLastAssistantMessage,
  attachTruncatedToLastAssistantMessage,
  chatActions,
  chatStore,
  snapshotVariants,
  switchVariantInMessages,
  toggleBookmarkInMessages,
  withRegeneratedVariants,
  createChatHistoryApi,
  createConversationSkillsApi,
} from '../../store/chat.store'
import type { ChatUIMessage, TokenUsageSnapshot } from '../../store/chat.store'
import { useChatStore } from '../../store/chat.hooks'
import { lookup } from '../../lib/nullable'
import { createDictation, stopSpeaking } from '../../lib/speech'
import { ChatThreadComposer } from './ChatThreadComposer'
import type { Snippet } from '../../lib/snippets'
import { ChatContextMeter } from './ChatContextMeter'
import {
  COMPACT_SYSTEM_PROMPT,
  buildCompactMessages,
  contextUsage,
  estimateConversationTokens,
  splitForCompact,
  summaryMessageText,
} from '../../lib/context-meter'
import { parseSlash } from '../../lib/slash-commands'
import type { SlashCommand } from '../../lib/slash-commands'
import { ChatFindBar } from './ChatFindBar'
import {
  CHAT_SHORTCUTS,
  isEditableTarget,
  matchesShortcut,
} from '../../lib/keyboard-shortcuts'
import { stepMessageIndex, threadKeyAction } from '../../lib/message-nav'
import { requestScrollToMessage } from '../../lib/scroll-to-message'
import { ChatQuoteButton } from './ChatQuoteButton'
import { appendQuoteToDraft, selectionToBlockquote } from '../../lib/quote'
import { ReplyStudio } from './ReplyStudio'
import { ChatThreadMessageList } from './ChatThreadMessageList'
import type { PendingFile, PendingImage } from './chat-thread-utils'
import {
  CONTINUE_PROMPT,
  FINAL_ANSWER_NUDGE,
  MAX_IMAGE_BYTES,
  MAX_PDF_BYTES,
  deleteMessageTurn,
  endsThread,
  isLengthFinishReason,
  needsFinalAnswerNudge,
  wasNudged,
  formatTokenCount,
  isImageFile,
  isPdfFile,
  partitionAttachableFiles,
  parseDataUrl,
  readFileAsDataUrl,
  guessImageMimeFromFilename,
  messageToPlainText,
  hasAssistantOutput,
  messagesBefore,
  userMessageToResendParts,
} from './chat-thread-utils'

/** Wait before a broken-off reply is asked for again automatically. */
const AUTO_RETRY_SECONDS = 5

export type SlashAction =
  | { type: 'new' }
  | { type: 'export'; format: 'md' | 'json' }
  | { type: 'model' }
  | { type: 'help' }
  | { type: 'skill'; name: string }

export default function ChatThread(props: {
  conversationId: string
  initialMessages: ChatUIMessage[]
  inputModalities?: string[]
  /** Whether the selected model accepts tool definitions. */
  supportsTools: boolean
  /** Selected model pricing, for estimating cost when the API reports none. */
  modelPricing?: ModelPricing
  contextLength?: number
  /** Committed key from the client (after blur); optional proxy env only for local dev. */
  openRouterApiKey: string
  providerId: string
  onLoadingChange: (isLoading: boolean) => void
  onRegisterStop?: (stop: (() => void) | null) => void
  onReconnectOpenRouter?: () => void
  /** Called when a send fails because the model it used is gone. */
  onModelUnavailable?: (providerId: string, modelId: string) => void
  /** Another model to offer when the selected one is busy or limited. */
  otherModel?: { name: string; use: () => void }
  onOpenPersonas?: () => void
  onSlashAction?: (action: SlashAction) => void
  snippets?: () => Snippet[]
}) {
  return (
    <Show when={props.conversationId} keyed>
      {(conversationId) => (
        <ChatThreadSession
          conversationId={conversationId}
          initialMessages={props.initialMessages}
          inputModalities={props.inputModalities}
          supportsTools={props.supportsTools}
          modelPricing={props.modelPricing}
          contextLength={props.contextLength}
          openRouterApiKey={props.openRouterApiKey}
          providerId={props.providerId}
          onLoadingChange={props.onLoadingChange}
          onRegisterStop={props.onRegisterStop}
          onReconnectOpenRouter={props.onReconnectOpenRouter}
          onModelUnavailable={props.onModelUnavailable}
          otherModel={props.otherModel}
          onOpenPersonas={props.onOpenPersonas}
          onSlashAction={props.onSlashAction}
          snippets={props.snippets}
        />
      )}
    </Show>
  )
}

function ChatThreadSession(props: {
  conversationId: string
  initialMessages: ChatUIMessage[]
  inputModalities?: string[]
  supportsTools: boolean
  modelPricing?: ModelPricing
  contextLength?: number
  /** Committed key from the client (after blur); optional proxy env only for local dev. */
  openRouterApiKey: string
  providerId: string
  onLoadingChange: (isLoading: boolean) => void
  onRegisterStop?: (stop: (() => void) | null) => void
  onReconnectOpenRouter?: () => void
  /** Called when a send fails because the model it used is gone. */
  onModelUnavailable?: (providerId: string, modelId: string) => void
  /** Another model to offer when the selected one is busy or limited. */
  otherModel?: { name: string; use: () => void }
  onOpenPersonas?: () => void
  onSlashAction?: (action: SlashAction) => void
  snippets?: () => Snippet[]
}) {
  // The parent remounts this session per conversation, so these are snapshots.
  const conversationId = untrack(() => props.conversationId)
  const initialMessages = untrack(() => props.initialMessages)
  const saved = loadDraft<PendingImage, PendingFile>(conversationId)
  /** Why the current reply is waiting (queued, rate limited…), if it is. */
  const [waitNote, setWaitNote] = createSignal('')
  /** Seconds until a broken-off reply is asked for again; 0 when not waiting. */
  const [autoRetryIn, setAutoRetryIn] = createSignal(0)
  let autoRetriedKey = ''
  const [draft, setDraft] = createSignal(saved.text)
  const [pendingImages, setPendingImages] = createSignal<PendingImage[]>(
    saved.images,
  )
  const [pendingFiles, setPendingFiles] = createSignal<PendingFile[]>(
    saved.files,
  )
  const [queued, setQueued] = createSignal<{
    text: string
    images: PendingImage[]
    files: PendingFile[]
  } | null>(null)
  // Keep the unsent draft per conversation. A queued send is stored too, so
  // leaving the chat puts it back in the composer instead of dropping it.
  createEffect(
    (): ChatDraft<PendingImage, PendingFile> => {
      const q = queued()
      if (!q) {
        return {
          text: draft(),
          images: pendingImages(),
          files: pendingFiles(),
        }
      }
      const extra = draft().trim()
      return {
        text: extra ? `${q.text}\n\n${draft()}` : q.text,
        images: [...q.images, ...pendingImages()],
        files: [...q.files, ...pendingFiles()],
      }
    },
    (d) => saveDraft(conversationId, d),
  )
  const dictation = createDictation((text) => setDraft(text))
  const stopDictation = () => dictation?.stop()
  const [attachError, setAttachError] = createSignal<string | null>(null)
  const [imageAttachNotice, setImageAttachNotice] = createSignal<string | null>(
    null,
  )
  const [imageButtonPulse, setImageButtonPulse] = createSignal(false)

  let imageAttachNoticeTimer: ReturnType<typeof setTimeout> | null = null
  let imageButtonPulseTimer: ReturnType<typeof setTimeout> | null = null

  function flashImageAttached(count: number) {
    if (imageAttachNoticeTimer != null) {
      clearTimeout(imageAttachNoticeTimer)
      imageAttachNoticeTimer = null
    }
    const msg =
      count === 1
        ? 'Image attached — it will send with your next message.'
        : `${count} images attached — they will send with your next message.`
    setImageAttachNotice(msg)
    imageAttachNoticeTimer = setTimeout(() => {
      setImageAttachNotice(null)
      imageAttachNoticeTimer = null
    }, 4200)

    if (imageButtonPulseTimer != null) {
      clearTimeout(imageButtonPulseTimer)
      imageButtonPulseTimer = null
    }
    setImageButtonPulse(true)
    imageButtonPulseTimer = setTimeout(() => {
      setImageButtonPulse(false)
      imageButtonPulseTimer = null
    }, 900)
  }

  const supportsImage = createMemo(() =>
    modelSupportsImageInput(props.inputModalities),
  )
  const supportsDocument = createMemo(() =>
    modelSupportsDocumentInput(props.inputModalities),
  )
  const [readingFiles, setReadingFiles] = createSignal(0)
  const attachmentSummary = createMemo(() => {
    if (readingFiles()) return 'Preparing attachments…'
    const imageCount = pendingImages().length
    const fileCount = pendingFiles().length

    if (imageCount > 0 || fileCount > 0) {
      const parts: string[] = []
      if (imageCount > 0) {
        parts.push(
          imageCount === 1 ? '1 image ready' : `${imageCount} images ready`,
        )
      }
      if (fileCount > 0) {
        parts.push(fileCount === 1 ? '1 PDF ready' : `${fileCount} PDFs ready`)
      }
      return `${parts.join(' · ')}. Press Send to include ${imageCount + fileCount === 1 ? 'it' : 'them'}.`
    }

    if (!supportsImage() && supportsDocument()) {
      return 'This model accepts PDFs, but not image uploads.'
    }
    if (!supportsImage() && !supportsDocument()) {
      return 'This model only accepts text. Switch models to attach images or PDFs.'
    }

    return null
  })

  const selectedModel = useChatStore((state) => state.selectedModel)
  const skillIds = useChatStore(
    (state) => lookup(state.conversationsById, conversationId)?.skillIds ?? [],
  )
  const skills = useChatStore((state) => state.skills)
  const project = useChatStore((state) =>
    findProject(
      state.projects,
      lookup(state.conversationsById, conversationId)?.projectId,
    ),
  )
  const chatSettings = useChatStore(
    (state) => lookup(state.conversationsById, conversationId)?.settings,
  )
  const enabledToolIds = useChatStore((state) => state.enabledToolIds)
  const sessionTotalTokens = useChatStore(
    (state) =>
      lookup(state.conversationsById, conversationId)?.sessionTotalTokens,
  )
  const sessionTotalCost = useChatStore(
    (state) =>
      lookup(state.conversationsById, conversationId)?.sessionTotalCost,
  )
  const sessionTotalSuffix = createMemo(() => {
    const session = sessionTotalTokens()
    if (typeof session !== 'number' || session <= 0) return ''
    const cost = sessionTotalCost()
    return ` · This chat: ~${formatTokenCount(session)} tokens${cost === undefined ? '' : `, ${formatCost(cost)}`} total`
  })
  const [costThreshold, setCostThreshold] = createSignal(loadCostThreshold())
  onSettled(() =>
    onCostThresholdChange(() => setCostThreshold(loadCostThreshold())),
  )
  const overThreshold = createMemo(() =>
    isOverThreshold(sessionTotalCost() ?? 0, costThreshold()),
  )

  /** Start of the in-flight model run (0 when idle); feeds `elapsedMs`. */
  let runStartedAt = 0
  let lastSent: { providerId: string; modelId: string } | undefined
  const chat = useChat({
    id: conversationId,
    initialMessages,
    onChunk: (chunk: StreamChunk) => {
      if (chunk.type !== 'RUN_FINISHED') return
      const elapsedMs = runStartedAt ? Date.now() - runStartedAt : 0
      runStartedAt = 0
      const truncated = isLengthFinishReason(chunk.finishReason)
      const u = chunk.usage
      if (!u) {
        queueMicrotask(() => {
          const msgs = chat.messages() as ChatUIMessage[]
          if (!msgs.some((m) => m.role === 'assistant')) return
          let next = msgs
          if (elapsedMs > 0) {
            next = attachElapsedToLastAssistantMessage(next, elapsedMs)
          }
          next = attachTruncatedToLastAssistantMessage(next, truncated)
          chat.setMessages(next as UIMessage[])
        })
        return
      }
      const cost = computeUsageCost(u, props.modelPricing)
      chatActions.recordConversationTokenUsage(conversationId, {
        promptTokens: u.promptTokens,
        completionTokens: u.completionTokens,
        totalTokens: u.totalTokens,
        ...(cost !== undefined ? { cost } : {}),
      })
      const recordedAt = Date.now()
      const snap: TokenUsageSnapshot = {
        promptTokens: u.promptTokens,
        completionTokens: u.completionTokens,
        totalTokens: u.totalTokens,
        ...(cost !== undefined ? { cost } : {}),
        recordedAt,
      }
      // Patch after the stream processor finishes this tick — avoids racing
      // `setMessages` against internal updates (which could clear or stale the list).
      queueMicrotask(() => {
        const msgs = chat.messages() as ChatUIMessage[]
        if (msgs.length === 0) return
        let foundAssistant = false
        for (let i = msgs.length - 1; i >= 0; i--) {
          if (msgs[i].role === 'assistant') {
            foundAssistant = true
            break
          }
        }
        if (!foundAssistant) return
        let next = attachTokenUsageToLastAssistantMessage(msgs, snap)
        if (elapsedMs > 0) {
          next = attachElapsedToLastAssistantMessage(next, elapsedMs)
        }
        next = attachTruncatedToLastAssistantMessage(next, truncated)
        chat.setMessages(next as UIMessage[])
      })
    },
    connection: stream((messages, _data, abortSignal) => {
      runStartedAt = Date.now()
      lastSent = { providerId: props.providerId, modelId: selectedModel() }
      return runAgent({
        apiKey: props.openRouterApiKey.trim(),
        providerId: lastSent.providerId,
        model: lastSent.modelId,
        messages,
        systemPrompt: composeSystemPrompt(
          skillIds(),
          skills(),
          chatSettings()?.systemPrompt,
          project(),
        ),
        temperature: chatSettings()?.temperature,
        maxTokens: chatSettings()?.maxTokens,
        tools: props.supportsTools
          ? createEnabledTools(enabledToolIds(), {
              skills: createConversationSkillsApi(conversationId),
              history: createChatHistoryApi(conversationId),
            })
          : [],
        abortSignal,
        onWait: (info) => setWaitNote(describeWait(info)),
        onResume: () => setWaitNote(''),
      })
    }),
    onFinish: () => {
      applyPendingVariants()
      commitConversationMessages()
    },
  })

  /** Earlier versions of a reply being regenerated; `length` is the expected message count when it finishes. */
  let pendingVariants: {
    prev: ReturnType<typeof snapshotVariants>
    length: number
  } | null = null

  function applyPendingVariants() {
    const pending = pendingVariants
    pendingVariants = null
    if (!pending) return
    const msgs = chat.messages() as ChatUIMessage[]
    const last = msgs[msgs.length - 1] as ChatUIMessage | undefined
    if (msgs.length !== pending.length || last?.role !== 'assistant') return
    const next = msgs.slice()
    next[next.length - 1] = withRegeneratedVariants(last, pending.prev)
    chat.setMessages(next as UIMessage[])
  }

  function commitConversationMessages(
    messages = chat.messages() as ChatUIMessage[],
  ) {
    chatActions.setConversationMessages(conversationId, messages)
  }

  function scheduleCommitCurrentMessages() {
    queueMicrotask(() => {
      commitConversationMessages()
    })
  }

  createEffect(
    () => ({ loading: chat.isLoading(), notify: props.onLoadingChange }),
    ({ loading, notify }) => {
      notify(loading)
    },
  )

  createEffect(
    () => chat.isLoading(),
    (loading) => {
      if (!loading) return
      startBackgroundKeepalive()
      return () => stopBackgroundKeepalive()
    },
  )

  createEffect(
    () => chat.error(),
    (error) => {
      if (!error) return
      scheduleCommitCurrentMessages()
      const sent = lastSent
      const info = classifyChatError(error, {
        hasPartialResponse: hasAssistantOutput(chat.messages().at(-1)),
      })
      if (sent && info.kind === 'model-unavailable')
        props.onModelUnavailable?.(sent.providerId, sent.modelId)
      // A busy model, or a reply that broke off, is asked again once without
      // the user having to press Retry.
      if (info.kind !== 'busy' && info.kind !== 'stream') return
      const failed = untrack(failedUserMessage)
      if (!failed) return
      const key = `${chat.messages().length}:${messageToPlainText(failed)}`
      if (key === autoRetriedKey) return
      autoRetriedKey = key
      let left = AUTO_RETRY_SECONDS
      setAutoRetryIn(left)
      const id = setInterval(() => {
        left -= 1
        setAutoRetryIn(left)
        if (left > 0) return
        clearInterval(id)
        if (chat.error() === error && !chat.isLoading())
          void resendUserMessage(failed)
      }, 1000)
      return () => {
        clearInterval(id)
        setAutoRetryIn(0)
      }
    },
  )

  const [followUps, setFollowUps] = createSignal<string[]>([])
  let followUpAbort: AbortController | undefined
  function cancelFollowUps() {
    followUpAbort?.abort()
    followUpAbort = undefined
    setFollowUps([])
  }
  onCleanup(() => followUpAbort?.abort())

  async function fetchFollowUps() {
    const msgs = chat.messages() as ChatUIMessage[]
    const last = msgs[msgs.length - 1] as ChatUIMessage | undefined
    if (last?.role !== 'assistant') return
    let userText = ''
    for (let i = msgs.length - 2; i >= 0; i--) {
      if (msgs[i].role === 'user') {
        userText = messageToPlainText(msgs[i])
        break
      }
    }
    const assistantText = messageToPlainText(last)
    if (!userText || !assistantText) return
    const ctrl = new AbortController()
    followUpAbort = ctrl
    try {
      // Through the shared queue, so a brief rate limit is waited out.
      const out = await runModelText({
        target: { providerId: props.providerId, modelId: selectedModel() },
        messages: buildFollowUpMessages(userText, assistantText),
        systemPrompt: FOLLOW_UP_SYSTEM_PROMPT,
        temperature: 0.7,
        maxTokens: 200,
        tools: [],
        signal: ctrl.signal,
      })
      if (!ctrl.signal.aborted) setFollowUps(parseFollowUps(out))
    } catch {
      /* follow-ups are best-effort */
    }
  }

  let titleAbort: AbortController | undefined
  onCleanup(() => titleAbort?.abort())

  /** Optional one-shot model title after the first exchange; failures are ignored. */
  async function generateSmartTitle() {
    const msgs = chat.messages() as ChatUIMessage[]
    const conversation = lookup(
      chatStore.state.conversationsById,
      conversationId,
    )
    if (
      !conversation ||
      !shouldGenerateTitle({
        enabled: readSmartTitles(),
        titleLocked: conversation.titleLocked === true,
        messageCount: msgs.length,
      })
    ) {
      return
    }
    const userText = messageToPlainText(msgs[0])
    const assistantText = messageToPlainText(msgs[1])
    if (msgs[0].role !== 'user' || !userText || !assistantText) return
    const ctrl = new AbortController()
    titleAbort = ctrl
    try {
      const out = await runModelText({
        target: { providerId: props.providerId, modelId: selectedModel() },
        messages: buildAutoTitleMessages(userText, assistantText),
        systemPrompt: AUTO_TITLE_SYSTEM_PROMPT,
        temperature: 0.3,
        maxTokens: 24,
        tools: [],
        signal: ctrl.signal,
      })
      const title = parseAutoTitle(out)
      if (title && !ctrl.signal.aborted) {
        chatActions.setAutoTitle(conversationId, title)
      }
    } catch {
      /* titles are best-effort */
    }
  }

  let stopped = false
  function stopReply() {
    stopped = true
    chat.stop()
    scheduleCommitCurrentMessages()
  }

  let nudgedFor: string | undefined
  createEffect(
    () => chat.isLoading(),
    (loading, prevLoading) => {
      if (loading) {
        stopped = false
        cancelFollowUps()
        return
      }
      if (prevLoading !== true || stopped || chat.error()) return
      const msgs = chat.messages()
      const lastId = msgs[msgs.length - 1]?.id
      // The loading effect can fire twice for one finished run before the
      // nudge lands in the list; nudge each run's last message only once.
      const willNudge =
        needsFinalAnswerNudge(msgs) && !wasNudged(msgs) && lastId !== nudgedFor
      if (willNudge) {
        nudgedFor = lastId
        void chat.sendMessage(FINAL_ANSWER_NUDGE)
        return
      }
      void generateSmartTitle()
      // Reached only after a clean finish: a failed run keeps the message
      // queued, and a nudge has to finish first.
      if (flushQueued()) return
      if (chatSettings()?.followUps) void fetchFollowUps()
    },
  )

  const [compacting, setCompacting] = createSignal(false)
  const [compactError, setCompactError] = createSignal<string | null>(null)
  const [compactNote, setCompactNote] = createSignal('')
  const [compactUndo, setCompactUndo] = createSignal<UIMessage[] | null>(null)
  let compactAbort: AbortController | undefined
  onCleanup(() => compactAbort?.abort())

  const contextMeter = createMemo(() =>
    contextUsage(
      estimateConversationTokens([
        ...(composeProjectContext(project())
          ? [composeProjectContext(project())]
          : []),
        ...chat.messages().map((m) => messageToPlainText(m)),
      ]),
      props.contextLength,
    ),
  )

  async function compactChat() {
    if (chat.isLoading() || compacting()) return
    const msgs = chat.messages() as ChatUIMessage[]
    const split = splitForCompact(msgs)
    if (!split) {
      setCompactError('Nothing to compact yet.')
      return
    }
    setCompactError(null)
    setCompacting(true)
    const ctrl = new AbortController()
    compactAbort = ctrl
    try {
      const out = await runModelText({
        target: { providerId: props.providerId, modelId: selectedModel() },
        messages: buildCompactMessages(
          split.older.map((m) => ({
            role: m.role,
            text: messageToPlainText(m),
          })),
        ),
        systemPrompt: COMPACT_SYSTEM_PROMPT,
        temperature: 0.2,
        maxTokens: 1200,
        tools: [],
        signal: ctrl.signal,
        onNote: setCompactNote,
      })
      if (ctrl.signal.aborted) return
      if (!out.trim()) throw new Error('Empty summary')
      const summary = {
        id: `compact-${Date.now()}`,
        role: 'user',
        parts: [{ type: 'text', content: summaryMessageText(out) }],
        createdAt: new Date(),
      } as UIMessage
      const next = [summary, ...split.recent] as UIMessage[]
      setCompactUndo(msgs as UIMessage[])
      chat.setMessages(next)
      commitConversationMessages(next as ChatUIMessage[])
    } catch (error) {
      if (!ctrl.signal.aborted) {
        setCompactError(
          error instanceof Error && error.message === 'Empty summary'
            ? 'Compact failed: the model returned an empty summary. Try again.'
            : `Compact failed. ${modelErrorMessage(error, props.providerId)}`,
        )
      }
    } finally {
      setCompacting(false)
      setCompactNote('')
    }
  }

  function undoCompact() {
    const prev = compactUndo()
    if (!prev || chat.isLoading()) return
    chat.setMessages(prev)
    commitConversationMessages(prev as ChatUIMessage[])
    setCompactUndo(null)
  }

  const lastAssistantMessageIndex = createMemo(() => {
    const msgs = chat.messages()
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'assistant') return i
    }
    return -1
  })

  const failedUserMessage = createMemo(() => {
    if (!chat.error()) return null
    const msgs = chat.messages() as ChatUIMessage[]
    for (let i = msgs.length - 1; i >= 0; i--) {
      const message = msgs[i]
      if (message.role !== 'user') continue
      if (userMessageToResendParts(message) !== null) return message
    }
    return null
  })

  function ensureConnected() {
    if (props.openRouterApiKey.trim()) return true
    props.onReconnectOpenRouter?.()
    return false
  }

  async function resendUserMessage(
    message: UIMessage,
    editedParts?: ContentPart[],
    prevVariants?: ReturnType<typeof snapshotVariants>,
  ) {
    if (message.role !== 'user' || chat.isLoading() || !ensureConnected())
      return
    const parts = editedParts ?? userMessageToResendParts(message)
    if (!parts || parts.length === 0) return
    const truncated = messagesBefore(chat.messages(), message.id)
    if (!truncated) return
    const following = chat.messages().slice(truncated.length + 1)
    const laterCount =
      following.length - (following[0]?.role === 'assistant' ? 1 : 0)
    if (laterCount > 0) {
      const ok = await askConfirm({
        title: `Remove ${laterCount} later message${laterCount === 1 ? '' : 's'}?`,
        body: 'Resending from here permanently removes everything after this message in this chat.',
        confirmLabel: 'Remove and resend',
        danger: true,
      })
      // The chat may have moved on while the question was open.
      if (!ok || chat.isLoading()) return
    }
    pendingVariants = prevVariants
      ? { prev: prevVariants, length: truncated.length + 2 }
      : null
    chat.setMessages(truncated)
    commitConversationMessages(truncated as ChatUIMessage[])
    const sendPromise = chat.sendMessage({
      content: parts,
    } as unknown as Parameters<typeof chat.sendMessage>[0])
    scheduleCommitCurrentMessages()
    await sendPromise
  }

  async function regenerateAssistantMessage(message: UIMessage) {
    if (message.role !== 'assistant' || chat.isLoading()) return
    const before = messagesBefore(chat.messages(), message.id)
    const user = before?.filter((m) => m.role === 'user').pop()
    if (!user) return
    const prev = snapshotVariants(message as ChatUIMessage)
    await resendUserMessage(user, undefined, prev)
  }

  function switchVariant(message: UIMessage, index: number) {
    if (chat.isLoading()) return
    const next = switchVariantInMessages(
      chat.messages() as ChatUIMessage[],
      message.id,
      index,
    )
    chat.setMessages(next as UIMessage[])
    commitConversationMessages(next)
  }

  const [focusedMessageId, setFocusedMessageId] = createSignal<string | null>(
    null,
  )
  onSettled(() => {
    const onKey = (event: KeyboardEvent) => {
      if (studio()) return
      const target = event.target
      const typing =
        isEditableTarget(target) ||
        (target instanceof Element &&
          target.closest('[role="dialog"]') !== null)
      const action = threadKeyAction(event, typing)
      if (!action) return
      const msgs = chat.messages() as ChatUIMessage[]
      const current = focusedMessageId()
      const index = msgs.findIndex((m) => m.id === current)
      if (action === 'clear') {
        if (current === null) return
        event.preventDefault()
        event.stopImmediatePropagation()
        setFocusedMessageId(null)
        return
      }
      if (action === 'next' || action === 'prev') {
        const next = stepMessageIndex(
          index === -1 ? null : index,
          msgs.length,
          action === 'next' ? 1 : -1,
        )
        if (next === null) return
        event.preventDefault()
        setFocusedMessageId(msgs[next].id)
        requestScrollToMessage(msgs[next].id)
        return
      }
      const msg = index === -1 ? undefined : msgs[index]
      if (!msg) return
      event.preventDefault()
      if (action === 'bookmark') {
        toggleBookmark(msg)
        return
      }
      navigator.clipboard
        .writeText(messageToPlainText(msg))
        .catch(() => undefined)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  function toggleBookmark(message: UIMessage) {
    const next = toggleBookmarkInMessages(
      chat.messages() as ChatUIMessage[],
      message.id,
    )
    chat.setMessages(next as UIMessage[])
    commitConversationMessages(next)
  }

  async function continueTruncatedMessage(message: UIMessage) {
    if (message.role !== 'assistant' || chat.isLoading()) return
    const msgs = chat.messages() as ChatUIMessage[]
    const target = message as ChatUIMessage
    const idx = msgs.findIndex((m) => m.id === target.id)
    if (idx === -1 || !endsThread(msgs, idx) || !target.truncated) return
    if (!ensureConnected()) return
    // A failed Continue leaves its hidden prompt behind; replace it instead of
    // stacking another. `truncated` stays until a later reply takes over.
    if (idx < msgs.length - 1) chat.setMessages(msgs.slice(0, idx + 1))
    const sendPromise = chat.sendMessage(CONTINUE_PROMPT)
    scheduleCommitCurrentMessages()
    await sendPromise
  }

  async function deleteMessage(message: UIMessage) {
    // Compacting replaces the list when it finishes, which would undo this.
    if (chat.isLoading() || compacting()) return
    const before = chat.messages() as ChatUIMessage[]
    const preview = deleteMessageTurn(before, message.id)
    if (!preview) return
    const withReply =
      message.role === 'user' && before.length - preview.length > 1
    const ok = await askConfirm({
      title: withReply
        ? 'Delete this message and its reply?'
        : 'Delete this message?',
      body: 'It is removed from this chat for good.',
      confirmLabel: 'Delete',
      danger: true,
    })
    if (!ok || chat.isLoading() || compacting()) return
    // Work from the list as it is now, not as it was when asked.
    const msgs = chat.messages() as ChatUIMessage[]
    const next = deleteMessageTurn(msgs, message.id)
    if (!next) return
    chat.setMessages(next as UIMessage[])
    commitConversationMessages(next)
    if (focusedMessageId() === message.id) setFocusedMessageId(null)
  }

  function branchFromMessage(message: UIMessage) {
    const upTo = messagesBefore(
      chat.messages() as ChatUIMessage[],
      message.id,
      true,
    )
    if (!upTo) return
    chatActions.setConversationMessages(
      conversationId,
      chat.messages() as ChatUIMessage[],
    )
    chatActions.branchConversation(conversationId, upTo)
  }

  onSettled(() => {
    props.onRegisterStop?.(stopReply)
    return () => {
      props.onRegisterStop?.(null)
      stopDictation()
      stopSpeaking()
      props.onLoadingChange(false)
      if (imageAttachNoticeTimer != null) {
        clearTimeout(imageAttachNoticeTimer)
        imageAttachNoticeTimer = null
      }
      if (imageButtonPulseTimer != null) {
        clearTimeout(imageButtonPulseTimer)
        imageButtonPulseTimer = null
      }
      commitConversationMessages()
    }
  })

  function removePendingImage(id: string) {
    setPendingImages((list) => {
      const found = list.find((p) => p.id === id)
      if (found) URL.revokeObjectURL(found.previewUrl)
      return list.filter((p) => p.id !== id)
    })
  }

  function removePendingFile(id: string) {
    setPendingFiles((list) => list.filter((p) => p.id !== id))
  }

  function onImageInput(e: Event & { currentTarget: HTMLInputElement }) {
    const input = e.currentTarget
    const files = Array.from(input.files ?? [])
    input.value = ''
    return attachDroppedFiles(files)
  }

  function onFileInput(e: Event & { currentTarget: HTMLInputElement }) {
    const input = e.currentTarget
    const files = Array.from(input.files ?? [])
    input.value = ''
    return attachDroppedFiles(files)
  }

  /** Drag-drop / paste entry: routes files through the same paths as the pickers. */
  async function attachDroppedFiles(files: File[]) {
    const { images, pdfs, error } = partitionAttachableFiles(files, {
      image: supportsImage(),
      document: supportsDocument(),
    })
    if (error) {
      setAttachError(error)
      if (!images.length && !pdfs.length) return
    }
    setReadingFiles((n) => n + 1)
    try {
      setAttachError(null)
      if (images.length) await attachImages(images)
      if (pdfs.length) await attachPdfs(pdfs)
      if (error) setAttachError(error)
    } finally {
      setReadingFiles((n) => n - 1)
    }
  }

  async function attachImages(files: File[]) {
    if (!files.length) return
    let sawUnsupportedFile = false
    const next: PendingImage[] = []
    try {
      for (const file of files) {
        if (!isImageFile(file)) {
          sawUnsupportedFile = true
          continue
        }
        if (file.size > MAX_IMAGE_BYTES) {
          setAttachError(
            `Image “${file.name}” is too large (max ${MAX_IMAGE_BYTES / 1024 / 1024}MB).`,
          )
          continue
        }
        const dataUrl = await readFileAsDataUrl(file)
        const { base64, mimeType: parsedMime } = parseDataUrl(dataUrl)
        let mimeType = parsedMime
        if (!mimeType.startsWith('image/')) {
          const guessed = guessImageMimeFromFilename(file.name)
          if (guessed) mimeType = guessed
        }
        if (!mimeType.startsWith('image/')) {
          setAttachError(
            `Could not detect image type for “${file.name}”. Try PNG or JPEG.`,
          )
          continue
        }
        const previewUrl = URL.createObjectURL(file)
        next.push({
          id: crypto.randomUUID(),
          mimeType,
          base64,
          previewUrl,
        })
      }
      if (next.length) {
        setPendingImages((p) => [...p, ...next])
        flashImageAttached(next.length)
      } else if (sawUnsupportedFile) {
        setAttachError(
          'No supported image files were attached. Try PNG, JPEG, WebP, GIF, BMP, SVG, HEIC, or HEIF.',
        )
      }
    } catch (err) {
      for (const img of next) URL.revokeObjectURL(img.previewUrl)
      setAttachError(
        err instanceof Error ? err.message : 'Could not read image file.',
      )
    }
  }

  async function attachPdfs(files: File[]) {
    if (!files.length) return
    const next: PendingFile[] = []
    try {
      for (const file of files) {
        if (!isPdfFile(file)) {
          setAttachError('Only PDF files are supported for document upload.')
          continue
        }
        if (file.size > MAX_PDF_BYTES) {
          setAttachError(
            `PDF “${file.name}” is too large (max ${MAX_PDF_BYTES / 1024 / 1024}MB).`,
          )
          continue
        }
        const dataUrl = await readFileAsDataUrl(file)
        const { mimeType, base64 } = parseDataUrl(dataUrl)
        next.push({
          id: crypto.randomUUID(),
          name: file.name || 'document.pdf',
          mimeType,
          base64,
        })
      }
      if (next.length) setPendingFiles((p) => [...p, ...next])
    } catch (err) {
      setAttachError(
        err instanceof Error ? err.message : 'Could not read document.',
      )
    }
  }

  function canSend() {
    if (queued() || readingFiles()) return false
    const t = draft().trim()
    if (t) return true
    if (pendingImages().length > 0) return true
    if (pendingFiles().length > 0) return true
    return false
  }

  function partsFrom(
    text: string,
    imgs: PendingImage[],
    docs: PendingFile[],
  ): ContentPart[] {
    const parts: ContentPart[] = []
    if (text) parts.push({ type: 'text', content: text })
    for (const img of imgs) {
      parts.push({
        type: 'image',
        source: { type: 'data', value: img.base64, mimeType: img.mimeType },
      })
    }
    for (const doc of docs) {
      parts.push({
        type: 'document',
        source: { type: 'data', value: doc.base64, mimeType: doc.mimeType },
        metadata: { filename: doc.name },
      })
    }
    return parts
  }

  function clearAttachNotice() {
    if (imageAttachNoticeTimer != null) {
      clearTimeout(imageAttachNoticeTimer)
      imageAttachNoticeTimer = null
    }
    setImageAttachNotice(null)
  }

  /** Hold the composer contents until the in-flight reply finishes. */
  function enqueueCurrent() {
    const prev = queued()
    if (prev) {
      for (const img of prev.images) URL.revokeObjectURL(img.previewUrl)
    }
    stopDictation()
    setQueued({
      text: draft().trim(),
      images: pendingImages(),
      files: pendingFiles(),
    })
    setDraft('')
    setPendingImages([])
    setPendingFiles([])
    clearAttachNotice()
  }

  function cancelQueued() {
    const q = queued()
    if (!q) return
    setQueued(null)
    setDraft((d) => (d.trim() ? `${q.text}\n\n${d}` : q.text))
    setPendingImages((imgs) => [...q.images, ...imgs])
    setPendingFiles((files) => [...q.files, ...files])
  }

  function flushQueued(): boolean {
    const q = queued()
    if (!q) return false
    if (!ensureConnected()) return false
    const parts = partsFrom(q.text, q.images, q.files)
    setQueued(null)
    if (parts.length === 0) return false
    for (const img of q.images) URL.revokeObjectURL(img.previewUrl)
    const sendPromise = chat.sendMessage({
      content: parts,
    } as unknown as Parameters<typeof chat.sendMessage>[0])
    scheduleCommitCurrentMessages()
    void sendPromise
    return true
  }

  /** Runs a picked/typed slash command; returns true when it was handled. */
  function runSlash(command: SlashCommand, arg: string): boolean {
    if (command.template) {
      setDraft(command.template)
      return true
    }
    const emit = props.onSlashAction
    switch (command.name) {
      case 'new':
      case 'clear':
        setDraft('')
        emit?.({ type: 'new' })
        return true
      case 'export':
        setDraft('')
        emit?.({
          type: 'export',
          format: arg.toLowerCase() === 'json' ? 'json' : 'md',
        })
        return true
      case 'model':
      case 'help':
        setDraft('')
        emit?.({ type: command.name })
        return true
      case 'skill':
        if (!arg) {
          setDraft('/skill ')
          return true
        }
        setDraft('')
        emit?.({ type: 'skill', name: arg })
        return true
    }
    return false
  }

  const [studio, setStudio] = createSignal('')
  function appendToDraft(text: string) {
    setDraft((d) => (d.trim() ? `${d}\n\n${text}` : text))
    focusDraft()
  }

  function focusDraft(start?: number) {
    const el = document.querySelector<HTMLTextAreaElement>(
      '[data-chat-composer]',
    )
    el?.focus()
    queueMicrotask(() => {
      if (el) el.setSelectionRange(start ?? el.value.length, el.value.length)
    })
  }

  async function onSubmit(e: Event) {
    e.preventDefault()
    if (!canSend()) return
    const slash = parseSlash(draft())
    if (slash && runSlash(slash.command, slash.arg)) return
    if (!ensureConnected()) return
    if (chat.isLoading()) {
      enqueueCurrent()
      return
    }
    stopDictation()

    const text = draft().trim()
    const imgs = pendingImages()
    const docs = pendingFiles()
    const parts = partsFrom(text, imgs, docs)

    if (parts.length === 0) return

    setDraft('')
    clearDraft(conversationId)
    for (const p of imgs) URL.revokeObjectURL(p.previewUrl)
    setPendingImages([])
    setPendingFiles([])
    clearAttachNotice()

    const sendPromise = chat.sendMessage({
      content: parts,
    } as unknown as Parameters<typeof chat.sendMessage>[0])
    scheduleCommitCurrentMessages()
    await sendPromise
  }

  const [findOpen, setFindOpen] = createSignal(false)
  onSettled(() => {
    const def = CHAT_SHORTCUTS.find((d) => d.id === 'findInChat')
    const onKey = (e: KeyboardEvent) => {
      if (studio() || !def || e.isComposing || !matchesShortcut(e, def.keys))
        return
      const a = document.activeElement
      // Leave native find alone while text is selected inside the composer.
      if (
        a instanceof HTMLTextAreaElement &&
        a.selectionStart !== a.selectionEnd
      )
        return
      e.preventDefault()
      setFindOpen(true)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const [dragging, setDragging] = createSignal(false)
  let dragDepth = 0
  const hasFiles = (e: DragEvent) =>
    Array.from(e.dataTransfer?.types ?? []).includes('Files')

  return (
    <div
      class="relative flex min-h-0 flex-1 flex-col"
      onDragEnter={(e) => {
        if (!hasFiles(e)) return
        e.preventDefault()
        dragDepth++
        setDragging(true)
      }}
      onDragOver={(e) => {
        if (hasFiles(e)) e.preventDefault()
      }}
      onDragLeave={(e) => {
        if (!hasFiles(e)) return
        dragDepth = Math.max(0, dragDepth - 1)
        if (dragDepth === 0) setDragging(false)
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return
        e.preventDefault()
        dragDepth = 0
        setDragging(false)
        void attachDroppedFiles(Array.from(e.dataTransfer?.files ?? []))
      }}
      onPaste={(e) => {
        const files = Array.from(e.clipboardData?.files ?? []).filter(
          (f) => isImageFile(f) || isPdfFile(f),
        )
        if (!files.length) return
        e.preventDefault()
        void attachDroppedFiles(files)
      }}
    >
      <Show when={findOpen()}>
        <ChatFindBar
          messages={() =>
            (chat.messages() as ChatUIMessage[]).map((m) => ({
              id: m.id,
              text: messageToPlainText(m),
            }))
          }
          onClose={() => setFindOpen(false)}
        />
      </Show>
      <Show when={dragging()}>
        <div
          data-testid="drop-overlay"
          class="border-primary bg-background/80 text-foreground pointer-events-none absolute inset-2 z-30 flex items-center justify-center rounded-xl border-2 border-dashed text-sm font-medium"
        >
          Drop images or PDFs to attach
        </div>
      </Show>
      <Show when={overThreshold()}>
        <p
          class="border-border bg-muted text-foreground border-b px-3 py-1.5 text-xs"
          role="alert"
        >
          Spending warning: this chat has cost{' '}
          {formatCost(sessionTotalCost() ?? 0)}, over your{' '}
          {formatCost(costThreshold() ?? 0)} limit.
        </p>
      </Show>
      <Show when={wasNudged(chat.messages())}>
        <p
          data-testid="nudge-notice"
          class="text-muted-foreground px-3 py-1 text-center text-xs"
        >
          Model returned no answer after using tools — asked again.
        </p>
      </Show>
      <Show when={studio()} keyed>
        {(original) => (
          <ReplyStudio
            original={original}
            onClose={() => setStudio('')}
            onInsert={appendToDraft}
          />
        )}
      </Show>
      <ChatThreadMessageList
        messages={() => chat.messages() as ChatUIMessage[]}
        isLoading={() => chat.isLoading()}
        lastAssistantMessageIndex={lastAssistantMessageIndex}
        sessionTotalSuffix={sessionTotalSuffix}
        onResendUserMessage={resendUserMessage}
        onRegenerateMessage={regenerateAssistantMessage}
        onContinueMessage={continueTruncatedMessage}
        onDeleteMessage={deleteMessage}
        onBranchMessage={branchFromMessage}
        onOpenStudio={setStudio}
        onToggleBookmark={toggleBookmark}
        onSwitchVariant={switchVariant}
        failedUserMessage={failedUserMessage}
        autoRetrySeconds={autoRetryIn}
        otherModelName={() => props.otherModel?.name}
        onTryOtherModel={(message) => {
          const other = props.otherModel
          if (!other) return
          other.use()
          // Let the model change settle before the send reads it.
          setTimeout(() => void resendUserMessage(message), 0)
        }}
        error={() => chat.error()}
        onReconnectOpenRouter={props.onReconnectOpenRouter}
        onOpenPersonas={props.onOpenPersonas}
        needsSignIn={!props.openRouterApiKey.trim()}
        providerName={getProvider(props.providerId).name}
        modelKey={() => `${props.providerId}\n${selectedModel()}`}
        onPickStarter={(prompt, example) => {
          const prefix = prompt + '\n\n'
          const existing = draft().trim() ? draft() : ''
          setDraft(prefix + (existing || example || ''))
          focusDraft(existing ? undefined : prefix.length)
        }}
        focusedMessageId={focusedMessageId}
      />
      <ChatQuoteButton
        onQuote={(text) => {
          setDraft((d) => appendQuoteToDraft(d, selectionToBlockquote(text)))
          focusDraft()
        }}
      />
      <Show when={chat.isLoading() && waitNote()}>
        <p
          role="status"
          data-testid="wait-notice"
          class="text-muted-foreground px-3 py-1 text-center text-xs"
        >
          {waitNote()}
        </p>
      </Show>
      <Show when={followUps().length > 0 && !chat.isLoading()}>
        <div
          class="mx-auto flex w-full max-w-3xl flex-wrap gap-2 px-3 pt-1"
          aria-label="Suggested follow-up questions"
        >
          <For each={followUps()}>
            {(q) => (
              <button
                type="button"
                class="border-border text-muted-foreground hover:bg-muted hover:text-foreground rounded-full border px-3 py-1 text-left text-xs"
                onClick={() => {
                  appendToDraft(q)
                  setFollowUps([])
                }}
              >
                {q}
              </button>
            )}
          </For>
        </div>
      </Show>
      <ChatContextMeter
        usage={contextMeter}
        compacting={compacting}
        note={compactNote}
        canUndo={() => compactUndo() !== null}
        error={compactError}
        disabled={() => chat.isLoading()}
        onCompact={() => void compactChat()}
        onUndo={undoCompact}
      />
      <ChatThreadComposer
        supportsImage={supportsImage}
        supportsDocument={supportsDocument}
        pendingImages={pendingImages}
        pendingFiles={pendingFiles}
        imageButtonPulse={imageButtonPulse}
        isLoading={() => chat.isLoading()}
        onImageInput={onImageInput}
        onFileInput={onFileInput}
        attachmentSummary={attachmentSummary}
        attachError={attachError}
        imageAttachNotice={imageAttachNotice}
        onRemovePendingImage={removePendingImage}
        onRemovePendingFile={removePendingFile}
        draft={draft}
        onDraftInput={setDraft}
        onSubmit={onSubmit}
        onPickSlash={(command) => runSlash(command, '')}
        snippets={props.snippets}
        needsSignIn={() => !props.openRouterApiKey.trim()}
        canSend={canSend}
        queuedPreview={() => {
          const q = queued()
          if (!q) return null
          return queuePreview({
            text: q.text,
            imageCount: q.images.length,
            fileCount: q.files.length,
          })
        }}
        queuedCanSendNow={() => !chat.isLoading()}
        onCancelQueued={cancelQueued}
        onSendQueued={() => {
          flushQueued()
        }}
        dictationSupported={dictation !== null}
        dictating={() => dictation?.active() ?? false}
        onToggleDictation={() => {
          if (!dictation) return
          if (dictation.active()) dictation.stop()
          else dictation.start(draft())
        }}
        onStop={stopReply}
      />
    </div>
  )
}
