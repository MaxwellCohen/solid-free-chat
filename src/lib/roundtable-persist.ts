import type { Persona } from './personas'
import {
  ROUNDTABLE_DEFAULT_ROUNDS,
  ROUNDTABLE_MAX_ROUNDS,
  clampRounds,
} from './roundtable'
import type { RoundtableTurn } from './roundtable'

const KEY = 'solid-free-chat:roundtable-draft-v1'
export const ROUNDTABLE_MAX_TOPIC = 8_000
export const ROUNDTABLE_MAX_TURN_TEXT = 20_000

export type RoundtableStarted = {
  topic: string
  personas: Persona[]
  providerId: string
  modelId: string
}

export type RoundtableDraft = {
  topic: string
  picked: string[]
  rounds: number
  model: string
  started: RoundtableStarted | null
  transcript: RoundtableTurn[]
  remaining: number[]
}

const empty = (): RoundtableDraft => ({
  topic: '',
  picked: [],
  rounds: ROUNDTABLE_DEFAULT_ROUNDS,
  model: '',
  started: null,
  transcript: [],
  remaining: [],
})

function isPersona(v: unknown): v is Persona {
  if (!v || typeof v !== 'object') return false
  const p = v as Persona
  return (
    typeof p.id === 'string' &&
    typeof p.name === 'string' &&
    typeof p.emoji === 'string' &&
    typeof p.instructions === 'string'
  )
}

function isTurn(v: unknown): v is RoundtableTurn {
  if (!v || typeof v !== 'object') return false
  const t = v as RoundtableTurn
  return (
    typeof t.id === 'string' &&
    typeof t.speaker === 'string' &&
    typeof t.text === 'string' &&
    typeof t.status === 'string'
  )
}

function sanitizeTurns(turns: RoundtableTurn[]): RoundtableTurn[] {
  // A turn cut off before its first word is dropped, not shown as finished:
  // its speaker is still queued, so Continue gives them the turn again.
  return turns
    .filter(isTurn)
    .filter((t) => !(t.status === 'running' && !t.text))
    .map((t) => ({
      ...t,
      text: t.text.slice(0, ROUNDTABLE_MAX_TURN_TEXT),
      status: t.status === 'running' ? ('stopped' as const) : t.status,
      error: typeof t.error === 'string' ? t.error : undefined,
    }))
}

function sanitizeStarted(v: unknown): RoundtableStarted | null {
  if (!v || typeof v !== 'object') return null
  const s = v as RoundtableStarted
  if (
    typeof s.topic !== 'string' ||
    typeof s.providerId !== 'string' ||
    typeof s.modelId !== 'string' ||
    !Array.isArray(s.personas) ||
    !s.personas.every(isPersona)
  ) {
    return null
  }
  return {
    topic: s.topic.slice(0, ROUNDTABLE_MAX_TOPIC),
    personas: s.personas,
    providerId: s.providerId,
    modelId: s.modelId,
  }
}

export function loadRoundtableDraft(
  storage: Pick<Storage, 'getItem'> = localStorage,
): RoundtableDraft {
  try {
    const raw = storage.getItem(KEY)
    if (!raw) return empty()
    const v = JSON.parse(raw) as Partial<RoundtableDraft>
    return {
      topic:
        typeof v.topic === 'string'
          ? v.topic.slice(0, ROUNDTABLE_MAX_TOPIC)
          : '',
      picked: Array.isArray(v.picked)
        ? v.picked.filter((x): x is string => typeof x === 'string')
        : [],
      rounds:
        typeof v.rounds === 'number'
          ? clampRounds(v.rounds)
          : ROUNDTABLE_DEFAULT_ROUNDS,
      model: typeof v.model === 'string' ? v.model : '',
      started: sanitizeStarted(v.started),
      transcript: Array.isArray(v.transcript)
        ? sanitizeTurns(v.transcript)
        : [],
      remaining: Array.isArray(v.remaining)
        ? v.remaining.filter(
            (n): n is number => typeof n === 'number' && Number.isFinite(n),
          )
        : [],
    }
  } catch {
    return empty()
  }
}

export function saveRoundtableDraft(
  draft: RoundtableDraft,
  storage: Pick<Storage, 'setItem' | 'removeItem'> = localStorage,
): void {
  try {
    const payload: RoundtableDraft = {
      topic: draft.topic.slice(0, ROUNDTABLE_MAX_TOPIC),
      picked: draft.picked,
      rounds: Math.min(
        ROUNDTABLE_MAX_ROUNDS,
        Math.max(1, draft.rounds || ROUNDTABLE_DEFAULT_ROUNDS),
      ),
      model: draft.model,
      started: draft.started,
      transcript: sanitizeTurns(draft.transcript),
      remaining: draft.remaining,
    }
    const emptyish =
      !payload.topic &&
      payload.picked.length === 0 &&
      !payload.model &&
      !payload.started &&
      payload.transcript.length === 0
    if (emptyish) storage.removeItem(KEY)
    else storage.setItem(KEY, JSON.stringify(payload))
  } catch {
    /* ignore */
  }
}

/** Why Start is disabled; null when it can start (ignoring API key / running). */
export function roundtableDisabledReason(opts: {
  running: boolean
  topic: string
  personaCount: number
  hasModel: boolean
  minPersonas: number
}): string | null {
  if (opts.running) return null
  if (!opts.topic.trim()) return 'Enter a topic to start.'
  if (opts.personaCount < opts.minPersonas)
    return `Pick at least ${opts.minPersonas} personas.`
  if (!opts.hasModel) return 'Choose a model.'
  return null
}
