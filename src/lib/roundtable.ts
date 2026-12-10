import { classifyChatError } from './chat-error'
import { briefErrorText, routerFallbackFor } from './model-run'
import type { Persona } from './personas'

/** Prefer friendly copy; avoid dumping raw provider JSON/stacks. */
export const roundtableErrorMessage = briefErrorText

export const ROUNDTABLE_MIN_PERSONAS = 2
export const ROUNDTABLE_MAX_PERSONAS = 4
export const ROUNDTABLE_MAX_ROUNDS = 5
export const ROUNDTABLE_DEFAULT_ROUNDS = 2
export const MODERATOR = 'moderator'

export type TurnStatus = 'running' | 'done' | 'error' | 'stopped'

export type RoundtableTurn = {
  id: string
  /** Persona id, or MODERATOR for user interjections. */
  speaker: string
  text: string
  status: TurnStatus
  error?: string
  /** Why a running turn has no text yet (queued, retrying). */
  note?: string
  /** Failed in a way the Free Models Router may well get past. */
  canTryRouter?: boolean
}

export type TurnRequest = {
  system: string
  /** A single user message holding the topic and transcript so far. */
  prompt: string
}

/** Streams text deltas for one turn; injected so tests can fake it. */
export type RoundtableRunner = (
  req: TurnRequest,
  signal: AbortSignal,
  /** Reports why the request is waiting; '' clears. */
  onNote?: (note: string) => void,
) => AsyncIterable<string | typeof TURN_RESTART>

/** Yielded by a runner when the turn is being asked for again from scratch. */
export const TURN_RESTART = Symbol('turn restart')

export function clampRounds(n: number): number {
  if (!Number.isFinite(n)) return ROUNDTABLE_DEFAULT_ROUNDS
  return Math.min(ROUNDTABLE_MAX_ROUNDS, Math.max(1, Math.round(n)))
}

/** Speaker indexes (into the personas list) for `rounds` full rounds. */
export function roundQueue(personaCount: number, rounds: number): number[] {
  const out: number[] = []
  for (let r = 0; r < clampRounds(rounds); r++) {
    for (let i = 0; i < personaCount; i++) out.push(i)
  }
  return out
}

export function speakerName(speaker: string, personas: Persona[]): string {
  if (speaker === MODERATOR) return 'Moderator'
  return personas.find((p) => p.id === speaker)?.name ?? speaker
}

function transcriptText(turns: RoundtableTurn[], personas: Persona[]): string {
  return turns
    .filter((t) => t.status !== 'error' && t.text.trim())
    .map((t) => `${speakerName(t.speaker, personas)}: ${t.text.trim()}`)
    .join('\n\n')
}

export function buildTurnRequest(opts: {
  topic: string
  personas: Persona[]
  speakerIndex: number
  transcript: RoundtableTurn[]
}): TurnRequest {
  const me = opts.personas[opts.speakerIndex]
  const others = opts.personas
    .filter((_, i) => i !== opts.speakerIndex)
    .map((p) => p.name)
  const system = `${me.instructions}\n\nYou are ${me.name} in a roundtable with ${others.join(', ')}. Keep replies under ~120 words, respond to what others said, stay in character. Reply with only your own words, without a name prefix.`
  const so = transcriptText(opts.transcript, opts.personas)
  const prompt =
    `Topic: ${opts.topic.trim()}\n\n` +
    (so ? `Conversation so far:\n\n${so}\n\n` : '') +
    `Now it is your turn, ${me.name}.`
  return { system, prompt }
}

/**
 * Runs the queued speakers one at a time. Stops at the first failure or abort
 * and returns the speakers still waiting (the failed one first) so the caller
 * can resume. `onUpdate(transcript)` fires on every change.
 */
export async function runTurns(opts: {
  topic: string
  personas: Persona[]
  transcript: RoundtableTurn[]
  queue: number[]
  runner: RoundtableRunner
  signal: AbortSignal
  onUpdate: (transcript: RoundtableTurn[]) => void
  /** The model every turn uses; lets a failed turn offer the router. */
  target?: { providerId: string; modelId: string }
  /** Drains moderator turns added mid-run; called before each turn. */
  inject?: () => RoundtableTurn[]
  /** Called with the speakers still to go each time a turn finishes. */
  onRemaining?: (remaining: number[]) => void
  newId?: () => string
}): Promise<{ transcript: RoundtableTurn[]; remaining: number[] }> {
  let n = 0
  const newId = opts.newId ?? (() => `rt-${Date.now()}-${n++}`)
  let transcript = opts.transcript
  const isAborted = () => opts.signal.aborted
  const queue = [...opts.queue]
  while (queue.length > 0) {
    if (opts.signal.aborted) break
    const idx = queue[0]
    const persona = opts.personas[idx]
    const id = newId()
    const base = [...transcript, ...(opts.inject?.() ?? [])]
    const req = buildTurnRequest({
      topic: opts.topic,
      personas: opts.personas,
      speakerIndex: idx,
      transcript: base,
    })
    let turn: RoundtableTurn = {
      id,
      speaker: persona.id,
      text: '',
      status: 'running',
    }
    const push = (patch: Partial<RoundtableTurn>) => {
      turn = { ...turn, ...patch }
      transcript = [...base, turn]
      opts.onUpdate(transcript)
    }
    push({})
    try {
      for await (const delta of opts.runner(req, opts.signal, (note) => {
        if (turn.status === 'running') push({ note: note || undefined })
      })) {
        if (isAborted()) break
        push({
          text: delta === TURN_RESTART ? '' : turn.text + delta,
          note: undefined,
        })
      }
      push({ status: isAborted() ? 'stopped' : 'done', note: undefined })
    } catch (e) {
      if (isAborted()) push({ status: 'stopped', note: undefined })
      else {
        const info = classifyChatError(e)
        push({
          status: 'error',
          note: undefined,
          error: roundtableErrorMessage(info),
          canTryRouter:
            !!opts.target && routerFallbackFor(e, opts.target) !== null,
        })
      }
    }
    if (transcript[transcript.length - 1].status === 'done') {
      queue.shift()
      opts.onRemaining?.([...queue])
    } else break
  }
  return { transcript, remaining: queue }
}

export function addModeratorTurn(
  transcript: RoundtableTurn[],
  text: string,
  id: string,
): RoundtableTurn[] {
  const t = text.trim()
  if (!t) return transcript
  return [...transcript, { id, speaker: MODERATOR, text: t, status: 'done' }]
}

/** Plain messages for converting the roundtable into a normal conversation. */
export function transcriptToChat(
  topic: string,
  personas: Persona[],
  transcript: RoundtableTurn[],
): { role: 'user' | 'assistant'; content: string }[] {
  const out: { role: 'user' | 'assistant'; content: string }[] = [
    { role: 'user', content: topic.trim() },
  ]
  for (const t of transcript) {
    if (t.status === 'error' || !t.text.trim()) continue
    if (t.speaker === MODERATOR) {
      out.push({ role: 'user', content: t.text.trim() })
    } else {
      const p = personas.find((x) => x.id === t.speaker)
      out.push({
        role: 'assistant',
        content: `**${p ? `${p.emoji} ${p.name}` : t.speaker}:** ${t.text.trim()}`,
      })
    }
  }
  return out
}
