import type { ChatConversation, ChatUIMessage } from '../store/chat.store'
import { idbAvailable, idbGet, idbSet } from './idb-kv'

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
  if (typeof c.id !== 'string' || !c.id || c.id === '__proto__') return false
  if (typeof c.title !== 'string') return false
  if (typeof c.updatedAt !== 'number' || !Number.isFinite(c.updatedAt)) {
    return false
  }
  if (!Array.isArray(c.skillIds)) return false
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

function readLocal(): string | null {
  try {
    return typeof localStorage === 'undefined'
      ? null
      : localStorage.getItem(CHAT_TRASH_KEY)
  } catch {
    return null
  }
}

/**
 * Trash lives next to the chats in IndexedDB: deleted chats can hold images,
 * which would not fit in localStorage. localStorage is only the fallback.
 */
export async function loadChatTrash(now = Date.now()): Promise<TrashEntry[]> {
  if (idbAvailable()) {
    try {
      return parseChatTrash(await idbGet(CHAT_TRASH_KEY), now)
    } catch {
      /* fall through to localStorage */
    }
  }
  return parseChatTrash(readLocal(), now)
}

/** Resolves false when nothing could be written (the trash is then in-memory only). */
export async function saveChatTrash(entries: TrashEntry[]): Promise<boolean> {
  const data = JSON.stringify(purgeTrash(entries))
  if (idbAvailable()) {
    try {
      await idbSet(CHAT_TRASH_KEY, data)
      return true
    } catch {
      /* fall through to localStorage */
    }
  }
  try {
    if (typeof localStorage === 'undefined') return false
    localStorage.setItem(CHAT_TRASH_KEY, data)
    return true
  } catch {
    return false
  }
}
