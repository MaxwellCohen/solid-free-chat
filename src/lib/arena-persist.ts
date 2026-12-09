import type { ArenaColumn } from './arena'
import { isFinished } from './arena'

const KEY = 'solid-free-chat:arena-draft-v1'
export const ARENA_MAX_PROMPT = 20_000
export const ARENA_MAX_RESULT_TEXT = 50_000

export type ArenaDraft = {
  prompt: string
  picks: string[]
  ranPrompt: string
  columns: ArenaColumn[]
  votedModelId: string | null
}

const empty: ArenaDraft = {
  prompt: '',
  picks: ['', '', ''],
  ranPrompt: '',
  columns: [],
  votedModelId: null,
}

function isColumn(v: unknown): v is ArenaColumn {
  if (!v || typeof v !== 'object') return false
  const c = v as ArenaColumn
  return (
    !!c.target &&
    typeof c.target.providerId === 'string' &&
    typeof c.target.modelId === 'string' &&
    typeof c.status === 'string' &&
    typeof c.text === 'string' &&
    typeof c.elapsedMs === 'number'
  )
}

/** Drop in-flight columns; keep finished results for restore. */
function sanitizeColumns(cols: ArenaColumn[]): ArenaColumn[] {
  return cols
    .filter(isColumn)
    .map((c) => ({
      ...c,
      text: c.text.slice(0, ARENA_MAX_RESULT_TEXT),
      status: isFinished(c.status)
        ? c.status
        : c.text
          ? ('stopped' as const)
          : ('idle' as const),
      error: typeof c.error === 'string' ? c.error : undefined,
    }))
    .filter((c) => c.status !== 'idle' || c.text)
}

export function loadArenaDraft(
  storage: Pick<Storage, 'getItem'> = localStorage,
): ArenaDraft {
  try {
    const raw = storage.getItem(KEY)
    if (!raw) return { ...empty, picks: ['', '', ''] }
    const v = JSON.parse(raw) as Partial<ArenaDraft>
    const picks = Array.isArray(v.picks)
      ? [0, 1, 2].map((i) => {
          const item = v.picks?.[i]
          return typeof item === 'string' ? item : ''
        })
      : ['', '', '']
    return {
      prompt:
        typeof v.prompt === 'string' ? v.prompt.slice(0, ARENA_MAX_PROMPT) : '',
      picks,
      ranPrompt:
        typeof v.ranPrompt === 'string'
          ? v.ranPrompt.slice(0, ARENA_MAX_PROMPT)
          : '',
      columns: Array.isArray(v.columns) ? sanitizeColumns(v.columns) : [],
      votedModelId: typeof v.votedModelId === 'string' ? v.votedModelId : null,
    }
  } catch {
    return { ...empty, picks: ['', '', ''] }
  }
}

export function saveArenaDraft(
  draft: ArenaDraft,
  storage: Pick<Storage, 'setItem' | 'removeItem'> = localStorage,
): void {
  try {
    const payload: ArenaDraft = {
      prompt: draft.prompt.slice(0, ARENA_MAX_PROMPT),
      picks: [0, 1, 2].map((i) => draft.picks[i] ?? ''),
      ranPrompt: draft.ranPrompt.slice(0, ARENA_MAX_PROMPT),
      columns: sanitizeColumns(draft.columns),
      votedModelId: draft.votedModelId,
    }
    const emptyish =
      !payload.prompt &&
      payload.picks.every((p) => !p) &&
      !payload.ranPrompt &&
      payload.columns.length === 0 &&
      !payload.votedModelId
    if (emptyish) storage.removeItem(KEY)
    else storage.setItem(KEY, JSON.stringify(payload))
  } catch {
    /* ignore quota */
  }
}

export function clearArenaDraft(
  storage: Pick<Storage, 'removeItem'> = localStorage,
): void {
  try {
    storage.removeItem(KEY)
  } catch {
    /* ignore */
  }
}

/** Why Compare is disabled; null when it can run (ignoring API key). */
export function arenaDisabledReason(opts: {
  running: boolean
  prompt: string
  targetCount: number
  pickCount: number
}): string | null {
  if (opts.running) return null
  if (!opts.prompt.trim()) return 'Enter a prompt to compare.'
  if (opts.pickCount < 2) return 'Pick at least two models.'
  if (opts.targetCount < 2)
    return 'Pick two different models (duplicates are ignored).'
  return null
}
