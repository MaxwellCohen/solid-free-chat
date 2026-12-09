import type { Files } from './dev-workspace'

/**
 * The workspace as the user left it (files, open tabs, typed prompt), kept in
 * localStorage so a reload or a trip to another page does not lose work.
 */
export interface DevDraft {
  files: Files
  selected: string
  openTabs: string[]
  prompt: string
}

export type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export const DRAFT_KEY = 'dev-workspace-draft'

function defaultStorage(): DraftStorage | undefined {
  return typeof localStorage === 'undefined' ? undefined : localStorage
}

export function loadDraft(
  storage: DraftStorage | undefined = defaultStorage(),
): DevDraft | undefined {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(DRAFT_KEY) ?? 'null')
    if (!parsed || typeof parsed !== 'object') return undefined
    const raw = parsed as Partial<Record<keyof DevDraft, unknown>>
    if (!raw.files || typeof raw.files !== 'object') return undefined
    const files: Files = {}
    for (const [path, content] of Object.entries(raw.files)) {
      if (typeof content === 'string') files[path] = content
    }
    const openTabs = Array.isArray(raw.openTabs)
      ? raw.openTabs.filter(
          (p): p is string => typeof p === 'string' && Object.hasOwn(files, p),
        )
      : []
    const selected =
      typeof raw.selected === 'string' && Object.hasOwn(files, raw.selected)
        ? raw.selected
        : (openTabs.at(0) ?? '')
    return {
      files,
      selected,
      openTabs,
      prompt: typeof raw.prompt === 'string' ? raw.prompt : '',
    }
  } catch {
    return undefined
  }
}

/** Returns false when the browser refused to store it (quota, private mode). */
export function saveDraft(
  draft: DevDraft,
  storage: DraftStorage | undefined = defaultStorage(),
): boolean {
  try {
    if (!storage) return false
    storage.setItem(DRAFT_KEY, JSON.stringify(draft))
    return true
  } catch {
    return false
  }
}

export function clearDraft(
  storage: DraftStorage | undefined = defaultStorage(),
): void {
  try {
    storage?.removeItem(DRAFT_KEY)
  } catch {
    /* ignore */
  }
}

export function sameFiles(a: Files, b: Files): boolean {
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length &&
    keys.every((k) => Object.hasOwn(b, k) && a[k] === b[k])
  )
}
