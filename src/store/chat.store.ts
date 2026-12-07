import { mergeSkills } from '../lib/skill-library'
import type { SkillDraft } from '../lib/skill-library'
import { Store } from '@tanstack/store'
import type { UIMessage } from '@tanstack/ai-client'
import { lookup } from '../lib/nullable'
import { DEFAULT_CHAT_MODEL } from '../lib/chat-models'
import { DEFAULT_ENABLED_TOOL_IDS, isKnownToolId } from '../lib/harness/tools'
import { normalizeTags } from '../lib/chat-tags'
import { cleanProjectDraft, normalizeProjects } from '../lib/chat-projects'
import type { ProjectDraft } from '../lib/chat-projects'
import { mergeChatSettings, normalizeChatSettings } from '../lib/chat-settings'
import type { ChatSettings } from '../lib/chat-settings'
import type {
  HarnessChatHistoryApi,
  HarnessSkillsApi,
} from '../lib/harness/tools'

/** Token counts from the provider for one completed model run (see RUN_FINISHED). */
export interface TokenUsageSnapshot {
  promptTokens: number
  completionTokens: number
  totalTokens: number
  /** USD: provider-reported, else computed from model pricing; absent when unknown. */
  cost?: number
  recordedAt: number
}

/** One alternative reply kept after the user regenerated an assistant message. */
export interface MessageVariant {
  parts: UIMessage['parts']
  tokenUsage?: TokenUsageSnapshot
}

/** Most variants kept per message; the oldest are dropped first. */
export const MAX_MESSAGE_VARIANTS = 8

/** UIMessage with optional per-reply usage (extension; persisted in local storage). */
export type ChatUIMessage = UIMessage & {
  tokenUsage?: TokenUsageSnapshot
  /** User starred this message; listed on the Saved page. */
  bookmarked?: boolean
  /** Wall-clock ms the model run took (assistant replies only). */
  elapsedMs?: number
  /** Reply stopped because it hit a token / length cap; offer Continue. */
  truncated?: boolean
  /**
   * All versions of this reply (oldest first), including the active one.
   * `parts`/`tokenUsage` always mirror `variants[variantIndex]`, so the active
   * variant is what is sent as context.
   */
  variants?: MessageVariant[]
  variantIndex?: number
}

/** Reusable skill: instructions composed into the system prompt when attached. */
export interface ChatSkill {
  id: string
  name: string
  instructions: string
  updatedAt: number
}

/** Groups chats and shares instructions + reference notes with them. */
export interface ChatProject {
  id: string
  name: string
  emoji: string
  instructions: string
  /** Reference text composed into the system prompt (capped). */
  notes: string
  createdAt: number
}

export interface ChatConversation {
  id: string
  title: string
  updatedAt: number
  /** Pinned chats are listed first in the sidebar. */
  pinned?: boolean
  /** Lowercase labels (max 5) used to filter the sidebar. */
  tags?: string[]
  /** Set when the user renamed the chat; disables auto-titling. */
  titleLocked?: boolean
  /** Project this chat belongs to (live link into `projects`). */
  projectId?: string
  /** Ordered skill ids attached to this chat (live links into `skills`). */
  skillIds: string[]
  /** Per-chat overrides; undefined fields use provider defaults. */
  settings?: ChatSettings
  /** Most recent usage reported by the API for this chat. */
  lastUsage?: TokenUsageSnapshot
  /** Sum of `totalTokens` from each completed run in this chat (approx. session usage). */
  sessionTotalTokens?: number
  /** Sum of known per-run costs (USD) in this chat. */
  sessionTotalCost?: number
}

export interface ChatConversationWithMessages extends ChatConversation {
  messages: ChatUIMessage[]
}

export interface ChatAppState {
  conversationOrder: string[]
  conversationsById: Record<string, ChatConversation>
  messagesByConversationId: Record<string, ChatUIMessage[]>
  currentConversationId: string | null
  selectedModel: string
  skills: ChatSkill[]
  projects: ChatProject[]
  /** Browser-local harness tools offered to the model (see `lib/harness/tools`). */
  enabledToolIds: string[]
}

type LegacyChatConversation = ChatConversationWithMessages & {
  customSystemMessage?: string
  messages?: unknown
}

type LegacyChatAppState = {
  conversations?: LegacyChatConversation[]
  currentConversationId?: string | null
  selectedModel?: string
  savedSystemPrompts?: unknown
  skills?: unknown
}

type PersistedChatState = {
  conversationOrder?: unknown
  conversationsById?: unknown
  messagesByConversationId?: unknown
  currentConversationId?: unknown
  selectedModel?: unknown
  savedSystemPrompts?: unknown
  skills?: unknown
  projects?: unknown
  enabledToolIds?: unknown
}

export const NEW_CHAT_TITLE = 'New chat'

const emptyState = (): ChatAppState => ({
  conversationOrder: [],
  conversationsById: {},
  messagesByConversationId: {},
  currentConversationId: null,
  selectedModel: DEFAULT_CHAT_MODEL,
  skills: [],
  projects: [],
  enabledToolIds: [...DEFAULT_ENABLED_TOOL_IDS],
})

export const chatStore = new Store<ChatAppState>(emptyState())

function newConversationId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID()
  }
  return `c-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
}

function newSkillId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID()
  }
  return `sk-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
}

function newProjectId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID()
  }
  return `p-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
}

function newConversation(
  now = Date.now(),
  id = newConversationId(),
): ChatConversation {
  return {
    id,
    title: NEW_CHAT_TITLE,
    updatedAt: now,
    skillIds: [],
  }
}

export function normalizeTokenUsageSnapshot(
  raw: unknown,
): TokenUsageSnapshot | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const o = raw as Record<string, unknown>
  const promptTokens = o.promptTokens
  const completionTokens = o.completionTokens
  const totalTokens = o.totalTokens
  const recordedAt = o.recordedAt
  const cost = o.cost
  if (
    typeof promptTokens !== 'number' ||
    typeof completionTokens !== 'number' ||
    typeof totalTokens !== 'number' ||
    !Number.isFinite(promptTokens) ||
    !Number.isFinite(completionTokens) ||
    !Number.isFinite(totalTokens)
  ) {
    return undefined
  }
  return {
    promptTokens,
    completionTokens,
    totalTokens,
    ...(typeof cost === 'number' && Number.isFinite(cost) && cost >= 0
      ? { cost }
      : {}),
    recordedAt:
      typeof recordedAt === 'number' && Number.isFinite(recordedAt)
        ? recordedAt
        : Date.now(),
  }
}

function normalizeSkillIds(
  raw: unknown,
  validIds: ReadonlySet<string>,
): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const ids: string[] = []
  for (const value of raw) {
    if (typeof value !== 'string') continue
    const id = value.trim()
    if (!id || seen.has(id) || !validIds.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

/** Normalize skills from `skills` or migrate from legacy `savedSystemPrompts`. */
export function normalizeSkills(
  skillsRaw: unknown,
  savedSystemPromptsRaw?: unknown,
): ChatSkill[] {
  if (Array.isArray(skillsRaw)) {
    return skillsRaw
      .filter(
        (p): p is Record<string, unknown> => p != null && typeof p === 'object',
      )
      .map((p) => ({
        id:
          typeof p.id === 'string' && p.id.trim() ? p.id.trim() : newSkillId(),
        name:
          typeof p.name === 'string' && p.name.trim()
            ? p.name.trim().slice(0, 120)
            : 'Untitled',
        instructions:
          typeof p.instructions === 'string'
            ? p.instructions
            : typeof p.text === 'string'
              ? p.text
              : '',
        updatedAt:
          typeof p.updatedAt === 'number' && Number.isFinite(p.updatedAt)
            ? p.updatedAt
            : Date.now(),
      }))
  }

  if (!Array.isArray(savedSystemPromptsRaw)) return []
  return savedSystemPromptsRaw
    .filter(
      (p): p is Record<string, unknown> => p != null && typeof p === 'object',
    )
    .map((p) => ({
      id: typeof p.id === 'string' && p.id.trim() ? p.id.trim() : newSkillId(),
      name:
        typeof p.name === 'string' && p.name.trim()
          ? p.name.trim().slice(0, 120)
          : 'Untitled',
      instructions: typeof p.text === 'string' ? p.text : '',
      updatedAt:
        typeof p.updatedAt === 'number' && Number.isFinite(p.updatedAt)
          ? p.updatedAt
          : Date.now(),
    }))
}

function findOrCreateSkillForInstructions(
  skills: ChatSkill[],
  instructions: string,
  name = 'Migrated from chat',
): { skills: ChatSkill[]; skillId: string } {
  const trimmed = instructions.trim()
  const existing = skills.find((s) => s.instructions.trim() === trimmed)
  if (existing) return { skills, skillId: existing.id }
  const skill: ChatSkill = {
    id: newSkillId(),
    name,
    instructions: trimmed,
    updatedAt: Date.now(),
  }
  return { skills: [...skills, skill], skillId: skill.id }
}

type ConversationNormalizeResult = {
  conversation: ChatConversation
  skills: ChatSkill[]
}

function normalizeConversationRecord(
  raw: unknown,
  fallbackId: string,
  skills: ChatSkill[],
): ConversationNormalizeResult {
  const now = Date.now()
  const source =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const id =
    typeof source.id === 'string' && source.id.trim()
      ? source.id.trim()
      : fallbackId
  const title =
    typeof source.title === 'string' && source.title.trim()
      ? source.title
      : NEW_CHAT_TITLE
  const updatedAt =
    typeof source.updatedAt === 'number' && Number.isFinite(source.updatedAt)
      ? source.updatedAt
      : now
  const lastUsage = normalizeTokenUsageSnapshot(source.lastUsage)
  const sessionTotalTokens =
    typeof source.sessionTotalTokens === 'number' &&
    Number.isFinite(source.sessionTotalTokens)
      ? source.sessionTotalTokens
      : undefined
  const sessionTotalCost =
    typeof source.sessionTotalCost === 'number' &&
    Number.isFinite(source.sessionTotalCost) &&
    source.sessionTotalCost >= 0
      ? source.sessionTotalCost
      : undefined

  let nextSkills = skills
  const validIds = new Set(nextSkills.map((s) => s.id))
  let skillIds = normalizeSkillIds(source.skillIds, validIds)

  const legacySystem =
    typeof source.customSystemMessage === 'string'
      ? source.customSystemMessage.trim()
      : ''

  if (skillIds.length === 0 && legacySystem) {
    const migrated = findOrCreateSkillForInstructions(nextSkills, legacySystem)
    nextSkills = migrated.skills
    skillIds = [migrated.skillId]
  }

  return {
    skills: nextSkills,
    conversation: {
      id,
      title,
      updatedAt,
      skillIds,
      ...(normalizeChatSettings(source.settings)
        ? { settings: normalizeChatSettings(source.settings) }
        : {}),
      ...(source.pinned === true ? { pinned: true } : {}),
      ...(typeof source.projectId === 'string' && source.projectId.trim()
        ? { projectId: source.projectId.trim() }
        : {}),
      ...(normalizeTags(source.tags).length
        ? { tags: normalizeTags(source.tags) }
        : {}),
      ...(source.titleLocked === true ? { titleLocked: true } : {}),
      ...(lastUsage ? { lastUsage } : {}),
      ...(sessionTotalTokens !== undefined ? { sessionTotalTokens } : {}),
      ...(sessionTotalCost !== undefined ? { sessionTotalCost } : {}),
    },
  }
}

/** Removes `projectId`s that point at no known project (mutates the map). */
function dropDanglingProjectIds(
  conversationsById: Record<string, ChatConversation>,
  projects: readonly { id: string }[],
) {
  const ids = new Set(projects.map((p) => p.id))
  for (const [id, conversation] of Object.entries(conversationsById)) {
    if (conversation.projectId && !ids.has(conversation.projectId)) {
      const { projectId: _projectId, ...rest } = conversation
      conversationsById[id] = rest
    }
  }
}

function normalizeConversationOrder(
  raw: unknown,
  conversationsById: Record<string, ChatConversation>,
): string[] {
  if (!Array.isArray(raw)) return Object.keys(conversationsById)
  const seen = new Set<string>()
  const order: string[] = []
  for (const value of raw) {
    if (typeof value !== 'string') continue
    const id = value.trim()
    if (!id || seen.has(id) || !Object.hasOwn(conversationsById, id)) continue
    seen.add(id)
    order.push(id)
  }
  for (const id of Object.keys(conversationsById)) {
    if (seen.has(id)) continue
    seen.add(id)
    order.push(id)
  }
  return order
}

function clampVariantIndex(raw: unknown, length: number): number {
  const n = typeof raw === 'number' && Number.isInteger(raw) ? raw : length - 1
  return Math.min(Math.max(n, 0), length - 1)
}

/** Valid variants only; fewer than two is not a choice, so it is dropped. */
function normalizeVariants(raw: unknown): MessageVariant[] | null {
  if (!Array.isArray(raw)) return null
  const out: MessageVariant[] = []
  for (const item of raw as unknown[]) {
    if (!item || typeof item !== 'object') continue
    const { parts, tokenUsage } = item as {
      parts?: unknown
      tokenUsage?: unknown
    }
    if (!Array.isArray(parts)) continue
    const usage = normalizeTokenUsageSnapshot(tokenUsage)
    out.push({
      parts: parts as UIMessage['parts'],
      ...(usage ? { tokenUsage: usage } : {}),
    })
  }
  return out.length >= 2 ? out.slice(-MAX_MESSAGE_VARIANTS) : null
}

const MESSAGE_ROLES = new Set(['system', 'user', 'assistant'])

function normalizeMessage(raw: unknown): ChatUIMessage | null {
  if (!raw || typeof raw !== 'object') return null
  const {
    bookmarked,
    variants,
    variantIndex,
    elapsedMs,
    truncated,
    ...message
  } = raw as UIMessage & {
    elapsedMs?: unknown
    tokenUsage?: unknown
    bookmarked?: unknown
    truncated?: unknown
    variants?: unknown
    variantIndex?: unknown
  }
  if (typeof message.id !== 'string' || !message.id) return null
  if (!MESSAGE_ROLES.has(message.role)) return null
  if (!Array.isArray(message.parts)) return null
  const parts = message.parts.filter(
    (part: unknown): part is UIMessage['parts'][number] =>
      !!part &&
      typeof part === 'object' &&
      typeof (part as { type?: unknown }).type === 'string',
  )
  const tokenUsage = normalizeTokenUsageSnapshot(message.tokenUsage)
  const createdAt =
    message.createdAt != null
      ? new Date(message.createdAt as unknown as string | number)
      : undefined
  const normalizedVariants = normalizeVariants(variants)
  return {
    ...message,
    parts,
    ...(normalizedVariants
      ? {
          variants: normalizedVariants,
          variantIndex: clampVariantIndex(
            variantIndex,
            normalizedVariants.length,
          ),
        }
      : {}),
    ...(bookmarked === true ? { bookmarked: true } : {}),
    ...(truncated === true ? { truncated: true } : {}),
    ...(typeof elapsedMs === 'number' &&
    Number.isFinite(elapsedMs) &&
    elapsedMs > 0
      ? { elapsedMs }
      : {}),
    createdAt:
      createdAt && !Number.isNaN(createdAt.getTime()) ? createdAt : undefined,
    ...(tokenUsage ? { tokenUsage } : {}),
  } as ChatUIMessage
}

function normalizeMessages(raw: unknown): ChatUIMessage[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((message) => normalizeMessage(message))
    .filter((message): message is ChatUIMessage => message != null)
}

function normalizePersistedChatState(raw: unknown): ChatAppState | null {
  if (!raw || typeof raw !== 'object') return null
  const source = raw as PersistedChatState
  const rawConversationsById =
    source.conversationsById &&
    typeof source.conversationsById === 'object' &&
    !Array.isArray(source.conversationsById)
      ? (source.conversationsById as Record<string, unknown>)
      : null

  if (!rawConversationsById) return null

  const rawMessagesByConversationId =
    source.messagesByConversationId &&
    typeof source.messagesByConversationId === 'object' &&
    !Array.isArray(source.messagesByConversationId)
      ? (source.messagesByConversationId as Record<string, unknown>)
      : {}

  let skills = normalizeSkills(source.skills, source.savedSystemPrompts)
  const conversationsById: Record<string, ChatConversation> = {}
  const messagesByConversationId: Record<string, ChatUIMessage[]> = {}

  for (const [key, value] of Object.entries(rawConversationsById)) {
    const result = normalizeConversationRecord(value, key, skills)
    skills = result.skills
    // `__proto__` as a record key would swap the map's prototype.
    if (result.conversation.id === '__proto__') continue
    conversationsById[result.conversation.id] = result.conversation
    messagesByConversationId[result.conversation.id] = normalizeMessages(
      rawMessagesByConversationId[key] ??
        rawMessagesByConversationId[result.conversation.id],
    )
  }

  const projects = normalizeProjects(source.projects, newProjectId)
  dropDanglingProjectIds(conversationsById, projects)

  const conversationOrder = normalizeConversationOrder(
    source.conversationOrder,
    conversationsById,
  )
  const currentConversationId =
    typeof source.currentConversationId === 'string' &&
    Object.hasOwn(conversationsById, source.currentConversationId)
      ? source.currentConversationId
      : (conversationOrder[0] ?? null)

  return {
    conversationOrder,
    conversationsById,
    messagesByConversationId,
    currentConversationId,
    selectedModel:
      typeof source.selectedModel === 'string' && source.selectedModel.trim()
        ? source.selectedModel
        : DEFAULT_CHAT_MODEL,
    skills,
    projects,
    enabledToolIds: normalizeEnabledToolIds(source.enabledToolIds),
  }
}

/** Missing (older saves) → defaults; unknown ids are dropped. */
function normalizeEnabledToolIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [...DEFAULT_ENABLED_TOOL_IDS]
  const ids = raw.filter(
    (id): id is string => typeof id === 'string' && isKnownToolId(id),
  )
  return [...new Set(ids)]
}

function normalizeLegacyChatState(
  raw: LegacyChatAppState,
): ChatAppState | null {
  const legacyConversations = Array.isArray(raw.conversations)
    ? raw.conversations
    : null
  if (!legacyConversations) return null

  let skills = normalizeSkills(raw.skills, raw.savedSystemPrompts)
  const conversationsById: Record<string, ChatConversation> = {}
  const messagesByConversationId: Record<string, ChatUIMessage[]> = {}
  const conversationOrder: string[] = []

  for (const value of legacyConversations) {
    const result = normalizeConversationRecord(
      value,
      newConversationId(),
      skills,
    )
    skills = result.skills
    if (
      result.conversation.id === '__proto__' ||
      Object.hasOwn(conversationsById, result.conversation.id)
    )
      continue
    conversationsById[result.conversation.id] = result.conversation
    messagesByConversationId[result.conversation.id] = normalizeMessages(
      value.messages,
    )
    conversationOrder.push(result.conversation.id)
  }

  const currentConversationId =
    typeof raw.currentConversationId === 'string' &&
    Object.hasOwn(conversationsById, raw.currentConversationId)
      ? raw.currentConversationId
      : (conversationOrder[0] ?? null)

  return {
    conversationOrder,
    conversationsById,
    messagesByConversationId,
    currentConversationId,
    selectedModel:
      typeof raw.selectedModel === 'string' && raw.selectedModel.trim()
        ? raw.selectedModel
        : DEFAULT_CHAT_MODEL,
    skills,
    projects: [],
    enabledToolIds: [...DEFAULT_ENABLED_TOOL_IDS],
  }
}

export function normalizeChatAppState(raw: unknown): ChatAppState | null {
  if (!raw || typeof raw !== 'object') return null
  const source = raw as Record<string, unknown>
  if (
    'conversationOrder' in source ||
    'conversationsById' in source ||
    'messagesByConversationId' in source
  ) {
    return normalizePersistedChatState(source as PersistedChatState)
  }
  if ('conversations' in source) {
    return normalizeLegacyChatState(source as LegacyChatAppState)
  }
  return null
}

function getConversation(
  state: ChatAppState,
  conversationId: string,
): ChatConversation | undefined {
  if (!Object.hasOwn(state.conversationsById, conversationId)) return undefined
  return state.conversationsById[conversationId]
}

function getConversationMessages(
  state: ChatAppState,
  conversationId: string,
): ChatUIMessage[] {
  return state.messagesByConversationId[conversationId] ?? []
}

export const chatActions = {
  resetToEmpty() {
    chatStore.setState(() => emptyState())
  },

  isEmpty() {
    return chatStore.state.conversationOrder.length === 0
  },

  hydrate(state: unknown) {
    const normalized = normalizeChatAppState(state)
    if (!normalized) return
    chatStore.setState(() => normalized)
  },

  ensureDefaultConversation() {
    chatStore.setState((s) => {
      if (s.conversationOrder.length > 0) {
        if (!s.currentConversationId) {
          return {
            ...s,
            currentConversationId: s.conversationOrder[0],
          }
        }
        return s
      }
      const conversation = newConversation()
      return {
        ...s,
        conversationOrder: [conversation.id],
        conversationsById: {
          ...s.conversationsById,
          [conversation.id]: conversation,
        },
        messagesByConversationId: {
          ...s.messagesByConversationId,
          [conversation.id]: [],
        },
        currentConversationId: conversation.id,
      }
    })
  },

  createConversation() {
    const conversation = newConversation()
    chatStore.setState((s) => ({
      ...s,
      conversationOrder: [conversation.id, ...s.conversationOrder],
      conversationsById: {
        ...s.conversationsById,
        [conversation.id]: conversation,
      },
      messagesByConversationId: {
        ...s.messagesByConversationId,
        [conversation.id]: [],
      },
      currentConversationId: conversation.id,
    }))
    return conversation.id
  },

  /** New conversation seeded with `messages` (history up to a branch point). */
  branchConversation(sourceId: string, messages: ChatUIMessage[]) {
    const conversation = newConversation()
    chatStore.setState((s) => {
      const source = getConversation(s, sourceId)
      const titleHint = deriveTitleFromMessages(messages)
      return {
        ...s,
        conversationOrder: [conversation.id, ...s.conversationOrder],
        conversationsById: {
          ...s.conversationsById,
          [conversation.id]: {
            ...conversation,
            title: titleHint ? truncate(titleHint, 52) : conversation.title,
            skillIds: [...(source?.skillIds ?? [])],
            ...(source?.projectId ? { projectId: source.projectId } : {}),
          },
        },
        messagesByConversationId: {
          ...s.messagesByConversationId,
          [conversation.id]: messages,
        },
        currentConversationId: conversation.id,
      }
    })
    return conversation.id
  },

  setCurrentConversationId(id: string | null) {
    chatStore.setState((s) => ({
      ...s,
      currentConversationId:
        id && id in s.conversationsById ? id : (s.conversationOrder[0] ?? null),
    }))
  },

  setSelectedModel(model: string) {
    chatStore.setState((s) => ({ ...s, selectedModel: model }))
  },

  toggleTool(toolId: string) {
    if (!isKnownToolId(toolId)) return
    chatStore.setState((s) => ({
      ...s,
      enabledToolIds: s.enabledToolIds.includes(toolId)
        ? s.enabledToolIds.filter((id) => id !== toolId)
        : [...s.enabledToolIds, toolId],
    }))
  },

  addSkill(name: string, instructions: string) {
    const trimmedName = name.trim()
    const trimmedInstructions = instructions.trim()
    if (!trimmedName || !trimmedInstructions) return undefined
    const id = newSkillId()
    chatStore.setState((s) => ({
      ...s,
      skills: [
        {
          id,
          name: trimmedName.slice(0, 120),
          instructions: trimmedInstructions,
          updatedAt: Date.now(),
        },
        ...s.skills,
      ],
    }))
    return id
  },

  /** Merge skills by name; returns how many were added / updated. */
  importSkills(incoming: SkillDraft[]) {
    let result = { added: 0, updated: 0 }
    chatStore.setState((s) => {
      const merged = mergeSkills(s.skills, incoming, newSkillId)
      result = { added: merged.added, updated: merged.updated }
      return merged.added || merged.updated
        ? { ...s, skills: merged.skills }
        : s
    })
    return result
  },

  updateSkill(
    skillId: string,
    patch: { name?: string; instructions?: string },
  ) {
    chatStore.setState((s) => {
      const index = s.skills.findIndex((skill) => skill.id === skillId)
      if (index < 0) return s
      const current = s.skills[index]
      const nextName =
        patch.name !== undefined
          ? patch.name.trim().slice(0, 120)
          : current.name
      const nextInstructions =
        patch.instructions !== undefined
          ? patch.instructions.trim()
          : current.instructions
      if (!nextName || !nextInstructions) return s
      const skills = s.skills.slice()
      skills[index] = {
        ...current,
        name: nextName,
        instructions: nextInstructions,
        updatedAt: Date.now(),
      }
      return { ...s, skills }
    })
  },

  deleteSkill(skillId: string) {
    chatStore.setState((s) => {
      const conversationsById: Record<string, ChatConversation> = {}
      for (const [id, conversation] of Object.entries(s.conversationsById)) {
        conversationsById[id] = {
          ...conversation,
          skillIds: conversation.skillIds.filter((sid) => sid !== skillId),
        }
      }
      return {
        ...s,
        skills: s.skills.filter((skill) => skill.id !== skillId),
        conversationsById,
      }
    })
  },

  setConversationSettings(
    conversationId: string,
    patch: Partial<Record<keyof ChatSettings, unknown>> | null,
  ) {
    chatStore.setState((s) => {
      const current = getConversation(s, conversationId)
      if (!current) return s
      const settings =
        patch === null ? undefined : mergeChatSettings(current.settings, patch)
      const next: ChatConversation = { ...current, settings }
      if (!settings) delete next.settings
      return {
        ...s,
        conversationsById: { ...s.conversationsById, [conversationId]: next },
      }
    })
  },

  setConversationSkillIds(conversationId: string, skillIds: string[]) {
    chatStore.setState((s) => {
      const current = getConversation(s, conversationId)
      if (!current) return s
      const validIds = new Set(s.skills.map((skill) => skill.id))
      return {
        ...s,
        conversationsById: {
          ...s.conversationsById,
          [conversationId]: {
            ...current,
            skillIds: normalizeSkillIds(skillIds, validIds),
            updatedAt: Date.now(),
          },
        },
      }
    })
  },

  toggleConversationSkill(conversationId: string, skillId: string) {
    chatStore.setState((s) => {
      const current = getConversation(s, conversationId)
      if (!current) return s
      if (!s.skills.some((skill) => skill.id === skillId)) return s
      const attached = current.skillIds.includes(skillId)
      const skillIds = attached
        ? current.skillIds.filter((id) => id !== skillId)
        : [...current.skillIds, skillId]
      return {
        ...s,
        conversationsById: {
          ...s.conversationsById,
          [conversationId]: {
            ...current,
            skillIds,
            updatedAt: Date.now(),
          },
        },
      }
    })
  },

  togglePinned(id: string) {
    chatStore.setState((s) => {
      const conversation = getConversation(s, id)
      if (!conversation) return s
      const { pinned: _pinned, ...rest } = conversation
      return {
        ...s,
        conversationsById: {
          ...s.conversationsById,
          [id]: conversation.pinned ? rest : { ...rest, pinned: true },
        },
      }
    })
  },

  createProject(draft: ProjectDraft): string | undefined {
    const clean = cleanProjectDraft(draft)
    if (!clean) return undefined
    const id = newProjectId()
    chatStore.setState((s) => ({
      ...s,
      projects: [...s.projects, { id, ...clean, createdAt: Date.now() }],
    }))
    return id
  },

  updateProject(id: string, draft: ProjectDraft) {
    const clean = cleanProjectDraft(draft)
    if (!clean) return
    chatStore.setState((s) => ({
      ...s,
      projects: s.projects.map((p) => (p.id === id ? { ...p, ...clean } : p)),
    }))
  },

  /** Removes the project; its chats are ungrouped, never deleted. */
  deleteProject(id: string) {
    chatStore.setState((s) => {
      const conversationsById = { ...s.conversationsById }
      for (const [cid, c] of Object.entries(conversationsById)) {
        if (c.projectId === id) {
          const { projectId: _projectId, ...rest } = c
          conversationsById[cid] = rest
        }
      }
      return {
        ...s,
        projects: s.projects.filter((p) => p.id !== id),
        conversationsById,
      }
    })
  },

  /** Moves a chat into a project, or out of any project when `projectId` is null. */
  setConversationProject(id: string, projectId: string | null) {
    chatStore.setState((s) => {
      const conversation = getConversation(s, id)
      if (!conversation) return s
      const { projectId: _projectId, ...rest } = conversation
      const valid =
        projectId != null && s.projects.some((p) => p.id === projectId)
      return {
        ...s,
        conversationsById: {
          ...s.conversationsById,
          [id]: valid ? { ...rest, projectId } : rest,
        },
      }
    })
  },

  /** New chat inside `projectId`; returns the chat id. */
  createConversationInProject(projectId: string) {
    const id = chatActions.createConversation()
    chatActions.setConversationProject(id, projectId)
    return id
  },

  setConversationTags(id: string, tags: string[]) {
    chatStore.setState((s) => {
      const conversation = getConversation(s, id)
      if (!conversation) return s
      const { tags: _tags, ...rest } = conversation
      const next = normalizeTags(tags)
      return {
        ...s,
        conversationsById: {
          ...s.conversationsById,
          [id]: next.length ? { ...rest, tags: next } : rest,
        },
      }
    })
  },

  renameConversation(id: string, title: string) {
    chatStore.setState((s) => {
      const conversation = getConversation(s, id)
      if (!conversation) return s
      const trimmed = title.trim()
      return {
        ...s,
        conversationsById: {
          ...s.conversationsById,
          [id]: {
            ...conversation,
            title: trimmed || NEW_CHAT_TITLE,
            ...(trimmed ? { titleLocked: true } : {}),
          },
        },
      }
    })
  },

  /** Model-generated title; unlike rename it does not lock the title. */
  setAutoTitle(id: string, title: string) {
    chatStore.setState((s) => {
      const conversation = getConversation(s, id)
      const next = truncate(title.trim(), 52)
      if (!conversation || conversation.titleLocked || !next) return s
      return {
        ...s,
        conversationsById: {
          ...s.conversationsById,
          [id]: { ...conversation, title: next },
        },
      }
    })
  },

  deleteConversation(id: string) {
    chatStore.setState((s) => {
      if (!(id in s.conversationsById)) return s
      const { [id]: _removedConversation, ...conversationsById } =
        s.conversationsById
      const { [id]: _removedMessages, ...messagesByConversationId } =
        s.messagesByConversationId
      const conversationOrder = s.conversationOrder.filter(
        (conversationId) => conversationId !== id,
      )
      const currentConversationId =
        s.currentConversationId === id
          ? (conversationOrder[0] ?? null)
          : s.currentConversationId

      return {
        ...s,
        conversationOrder,
        conversationsById,
        messagesByConversationId,
        currentConversationId,
      }
    })
  },

  /**
   * Re-insert a soft-deleted chat (from trash/undo). No-op when the id
   * already exists so a double-undo cannot clobber a newer chat.
   */
  restoreConversation(
    conversation: ChatConversation,
    messages: ChatUIMessage[],
    orderIndex = 0,
  ) {
    chatStore.setState((s) => {
      if (Object.hasOwn(s.conversationsById, conversation.id)) return s
      const conversationOrder = s.conversationOrder.filter(
        (id) => id !== conversation.id,
      )
      const idx = Math.min(Math.max(0, orderIndex), conversationOrder.length)
      conversationOrder.splice(idx, 0, conversation.id)
      // The trash is read back from storage, and the chat's project may have
      // been deleted since: validate both like any other stored chat.
      const restored = { [conversation.id]: conversation }
      dropDanglingProjectIds(restored, s.projects)
      return {
        ...s,
        conversationOrder,
        conversationsById: {
          ...s.conversationsById,
          ...restored,
        },
        messagesByConversationId: {
          ...s.messagesByConversationId,
          [conversation.id]: normalizeMessages(messages),
        },
        currentConversationId: conversation.id,
      }
    })
  },

  recordConversationTokenUsage(
    conversationId: string,
    usage: Omit<TokenUsageSnapshot, 'recordedAt'>,
  ) {
    const recordedAt = Date.now()
    chatStore.setState((s) => {
      const conversation = getConversation(s, conversationId)
      if (!conversation) return s
      const prevSession = conversation.sessionTotalTokens ?? 0
      return {
        ...s,
        conversationsById: {
          ...s.conversationsById,
          [conversationId]: {
            ...conversation,
            lastUsage: { ...usage, recordedAt },
            sessionTotalTokens: prevSession + usage.totalTokens,
            ...(usage.cost !== undefined
              ? {
                  sessionTotalCost:
                    (conversation.sessionTotalCost ?? 0) + usage.cost,
                }
              : {}),
            updatedAt: Date.now(),
          },
        },
      }
    })
  },

  /** Show another stored version of a regenerated reply. */
  setMessageVariant(conversationId: string, messageId: string, index: number) {
    chatStore.setState((s) => {
      const messages = lookup(s.messagesByConversationId, conversationId)
      if (!messages?.some((m) => m.id === messageId)) return s
      return {
        ...s,
        messagesByConversationId: {
          ...s.messagesByConversationId,
          [conversationId]: switchVariantInMessages(messages, messageId, index),
        },
      }
    })
  },

  /** Flip the bookmark flag on one message. */
  toggleMessageBookmark(conversationId: string, messageId: string) {
    chatStore.setState((s) => {
      const messages = lookup(s.messagesByConversationId, conversationId)
      if (!messages?.some((m) => m.id === messageId)) return s
      return {
        ...s,
        messagesByConversationId: {
          ...s.messagesByConversationId,
          [conversationId]: toggleBookmarkInMessages(messages, messageId),
        },
      }
    })
  },

  /** Replace the committed history for one conversation. */
  setConversationMessages(conversationId: string, messages: ChatUIMessage[]) {
    chatStore.setState((s) => {
      const conversation = getConversation(s, conversationId)
      if (!conversation) return s
      const titleHint = deriveTitleFromMessages(messages)
      let title = conversation.title
      if (
        conversation.title === NEW_CHAT_TITLE &&
        !conversation.titleLocked &&
        titleHint
      ) {
        title = truncate(titleHint, 52)
      }
      return {
        ...s,
        conversationsById: {
          ...s.conversationsById,
          [conversationId]: {
            ...conversation,
            title,
            updatedAt: Date.now(),
          },
        },
        messagesByConversationId: {
          ...s.messagesByConversationId,
          [conversationId]: messages,
        },
      }
    })
  },
}

export const chatSelectors = {
  conversationList(state: ChatAppState): ChatConversation[] {
    const all = state.conversationOrder
      .map((id) => getConversation(state, id))
      .filter(
        (conversation): conversation is ChatConversation =>
          conversation != null,
      )
    return [...all.filter((c) => c.pinned), ...all.filter((c) => !c.pinned)]
  },
}

function truncate(s: string, max: number): string {
  const t = s.trim()
  if (t.length <= max) return t
  return `${t.slice(0, max - 1)}…`
}

/** Attach usage to the last assistant message (the one that just finished streaming). */
export function attachTokenUsageToLastAssistantMessage(
  messages: ChatUIMessage[],
  usage: TokenUsageSnapshot,
): ChatUIMessage[] {
  const next = messages.slice()
  for (let i = next.length - 1; i >= 0; i--) {
    if (next[i].role === 'assistant') {
      next[i] = { ...next[i], tokenUsage: usage }
      break
    }
  }
  return next
}

/** Mark (or clear) truncation on the last assistant message. */
export function attachTruncatedToLastAssistantMessage(
  messages: ChatUIMessage[],
  truncated: boolean,
): ChatUIMessage[] {
  const next = messages.slice()
  for (let i = next.length - 1; i >= 0; i--) {
    if (next[i].role === 'assistant') {
      const { truncated: _was, ...rest } = next[i]
      next[i] = truncated ? { ...rest, truncated: true } : rest
      break
    }
  }
  return next
}

/** Attach run duration to the last assistant message. */
export function attachElapsedToLastAssistantMessage(
  messages: ChatUIMessage[],
  elapsedMs: number,
): ChatUIMessage[] {
  const next = messages.slice()
  for (let i = next.length - 1; i >= 0; i--) {
    if (next[i].role === 'assistant') {
      next[i] = { ...next[i], elapsedMs }
      break
    }
  }
  return next
}

/** The message's variant list and active index, with the active entry refreshed from the message. */
export function snapshotVariants(message: ChatUIMessage): {
  variants: MessageVariant[]
  index: number
} {
  const current: MessageVariant = {
    parts: message.parts,
    ...(message.tokenUsage ? { tokenUsage: message.tokenUsage } : {}),
  }
  if (!message.variants?.length) return { variants: [current], index: 0 }
  const index = clampVariantIndex(message.variantIndex, message.variants.length)
  const variants = message.variants.slice()
  variants[index] = current
  return { variants, index }
}

/** Attach earlier versions (`prev`) to a freshly regenerated reply, which becomes the active one. */
export function withRegeneratedVariants(
  message: ChatUIMessage,
  prev: { variants: MessageVariant[] },
): ChatUIMessage {
  const variants = [
    ...prev.variants,
    {
      parts: message.parts,
      ...(message.tokenUsage ? { tokenUsage: message.tokenUsage } : {}),
    },
  ].slice(-MAX_MESSAGE_VARIANTS)
  return { ...message, variants, variantIndex: variants.length - 1 }
}

/** Make variant `index` the active content of one message. */
export function switchVariantInMessages(
  messages: ChatUIMessage[],
  messageId: string,
  index: number,
): ChatUIMessage[] {
  return messages.map((m) => {
    if (m.id !== messageId) return m
    const { variants } = snapshotVariants(m)
    if (variants.length < 2 || index < 0 || index >= variants.length) return m
    const { tokenUsage: _drop, elapsedMs: _elapsed, ...rest } = m
    const target = variants[index]
    return {
      ...rest,
      parts: target.parts,
      ...(target.tokenUsage ? { tokenUsage: target.tokenUsage } : {}),
      variants,
      variantIndex: index,
    }
  })
}

/** Toggle `bookmarked` on one message, dropping the key when cleared. */
export function toggleBookmarkInMessages(
  messages: ChatUIMessage[],
  messageId: string,
): ChatUIMessage[] {
  return messages.map((m) => {
    if (m.id !== messageId) return m
    const { bookmarked, ...rest } = m
    return bookmarked ? rest : { ...rest, bookmarked: true }
  })
}

function deriveTitleFromMessages(messages: UIMessage[]): string | null {
  for (const m of messages) {
    if (m.role !== 'user') continue
    const parts = m.parts
    for (const p of parts) {
      if (p.type === 'text' && p.content.trim()) {
        return p.content.trim()
      }
    }
  }
  return null
}

/** Skill operations for harness tools, scoped to one conversation's attachments. */
export function createConversationSkillsApi(
  conversationId: string,
): HarnessSkillsApi {
  const attachedIds = () =>
    lookup(chatStore.state.conversationsById, conversationId)?.skillIds ?? []
  const exists = (skillId: string) =>
    chatStore.state.skills.some((skill) => skill.id === skillId)
  return {
    list: () => {
      const attached = new Set(attachedIds())
      return chatStore.state.skills.map((skill) => ({
        id: skill.id,
        name: skill.name,
        instructions: skill.instructions,
        attached: attached.has(skill.id),
      }))
    },
    create: (name, instructions) => chatActions.addSkill(name, instructions),
    update: (skillId, patch) => {
      if (!exists(skillId)) return false
      const before = chatStore.state.skills.find(
        (skill) => skill.id === skillId,
      )
      chatActions.updateSkill(skillId, patch)
      return (
        chatStore.state.skills.find((skill) => skill.id === skillId) !== before
      )
    },
    setAttached: (skillId, attached) => {
      if (!exists(skillId)) return false
      if (!(conversationId in chatStore.state.conversationsById)) return false
      if (attachedIds().includes(skillId) !== attached) {
        chatActions.toggleConversationSkill(conversationId, skillId)
      }
      return true
    },
  }
}

/** Read-only access to every saved chat except `conversationId`, for the history tools. */
export function createChatHistoryApi(
  conversationId: string,
): HarnessChatHistoryApi {
  return {
    list: () =>
      chatSelectors
        .conversationList(chatStore.state)
        .filter((conversation) => conversation.id !== conversationId)
        .map((conversation) => ({
          id: conversation.id,
          title: conversation.title,
          updatedAt: conversation.updatedAt,
          messages: getConversationMessages(chatStore.state, conversation.id),
        })),
  }
}
