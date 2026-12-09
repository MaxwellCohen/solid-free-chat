/**
 * Keeps what the user typed on a feature page across navigation and reloads.
 * See docs/adding-a-feature.md.
 */
type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export type DraftStore<T> = {
  /** Saved draft merged over the defaults; never throws. */
  load: () => T
  save: (draft: T) => void
  clear: () => void
}

function sameShape(value: unknown, fallback: unknown): boolean {
  if (fallback === null) return value === null || typeof value === 'string'
  if (Array.isArray(fallback)) return Array.isArray(value)
  return typeof value === typeof fallback && value !== null
}

/**
 * `defaults` is both the empty draft and the schema: a saved field is kept
 * only when its type matches the default's (so stale or corrupt data cannot
 * break the page). Pass `check` for anything stricter, e.g. array contents.
 */
export function createDraftStore<T extends Record<string, unknown>>(
  key: string,
  defaults: T,
  options: {
    check?: (draft: T) => T
    storage?: () => StorageLike
    /** Longest string kept per field; longer text is cut, not dropped. */
    maxText?: number
  } = {},
): DraftStore<T> {
  const storage = options.storage ?? (() => localStorage)
  const maxText = options.maxText ?? 100_000
  const fresh = () => structuredClone(defaults)
  return {
    load() {
      try {
        const raw = storage().getItem(key)
        if (!raw) return fresh()
        const saved = JSON.parse(raw) as unknown
        if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
          return fresh()
        }
        const out = fresh() as Record<string, unknown>
        for (const k of Object.keys(defaults)) {
          const v = (saved as Record<string, unknown>)[k]
          if (v === undefined || !sameShape(v, defaults[k])) continue
          out[k] = typeof v === 'string' ? v.slice(0, maxText) : v
        }
        return options.check ? options.check(out as T) : (out as T)
      } catch {
        return fresh()
      }
    },
    save(draft) {
      try {
        storage().setItem(key, JSON.stringify(draft))
      } catch {
        /* storage full or unavailable: the draft just is not kept */
      }
    },
    clear() {
      try {
        storage().removeItem(key)
      } catch {
        /* ignore */
      }
    },
  }
}
