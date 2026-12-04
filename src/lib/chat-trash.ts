import type { ChatConversation, ChatUIMessage } from '../store/chat.store'

export const CHAT_TRASH_KEY = 'solid-free-chat:trash'
/** Keep soft-deleted chats for a week. */
export const TRASH_TTL_MS = 7 * 24 * 60 * 60 * 1000
/** Cap retained trash so a delete binge cannot blow past storage. */
export const MAX_TRASH_ENTRIES = 40
/** How long the Undo toast stays up after a delete. */
export const UNDO_TOAST_MS = 10_000

export type TrashEntry = {
  deletedAt: number
  /** Index in `conversationOrder` at delete time (for restore placement). */
  orderIndex: number
  conversation: ChatConversation
  messages: ChatUIMessage[]
}

/** Drop expired rows and enforce the size cap (newest kept). */
export function purgeTrash(
  entries: TrashEntry[],
  now = Date.now(),
): TrashEntry[] {
  const kept = entries.filter(
    (e) => Number.isFinite(e.deletedAt) && now - e.deletedAt <= TRASH_TTL_MS,
  )
  if (kept.length <= MAX_TRASH_ENTRIES) return kept
  return kept
    .slice()
    .sort((a, b) => b.deletedAt - a.deletedAt)
    .slice(0, MAX_TRASH_ENTRIES)
}

/** Insert or replace by conversation id; newest first after purge. */
export function pushTrashEntry(
  entries: TrashEntry[],
  entry: TrashEntry,
  now = Date.now(),
): TrashEntry[] {
  const without = entries.filter(
    (e) => e.conversation.id !== entry.conversation.id,
  )
  return purgeTrash([entry, ...without], now)
}

/** Remove one entry by conversation id. */
export function takeTrashEntry(
  entries: TrashEntry[],
  conversationId: string,
): { next: TrashEntry[]; entry: TrashEntry | null } {
  const idx = entries.findIndex((e) => e.conversation.id === conversationId)
  if (idx === -1) return { next: entries, entry: null }
  const entry = entries[idx]
  return {
    next: [...entries.slice(0, idx), ...entries.slice(idx + 1)],
    entry,
  }
}

function isTrashEntry(raw: unknown): raw is TrashEntry {
  if (!raw || typeof raw !== 'object') return false
  const o = raw as Record<string, unknown>
  if (typeof o.deletedAt !== 'number' || !Number.isFinite(o.deletedAt)) {
    return false
  }
  if (typeof o.orderIndex !== 'number' || !Number.isFinite(o.orderIndex)) {
    return false
  }
  if (!o.conversation || typeof o.conversation !== 'object') return false
  const c = o.conversation as Record<string, unknown>
  if (typeof c.id !== 'string' || !c.id) return false
  if (typeof c.title !== 'string') return false
  if (!Array.isArray(o.messages)) return false
  return true
}

export function parseChatTrash(
  raw: string | null,
  now = Date.now(),
): TrashEntry[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return purgeTrash(parsed.filter(isTrashEntry), now)
  } catch {
    return []
  }
}

export function loadChatTrash(now = Date.now()): TrashEntry[] {
  if (typeof localStorage === 'undefined') return []
  try {
    return parseChatTrash(localStorage.getItem(CHAT_TRASH_KEY), now)
  } catch {
    return []
  }
}

export function saveChatTrash(entries: TrashEntry[]): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(CHAT_TRASH_KEY, JSON.stringify(purgeTrash(entries)))
  } catch {
    /* quota or private mode — undo still works in-memory for this session */
  }
}
