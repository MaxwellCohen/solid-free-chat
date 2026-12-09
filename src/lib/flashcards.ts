export const MIN_CARDS = 5
export const MAX_CARDS = 12
const MAX_SOURCE_CHARS = 8000
const MAX_FIELD_CHARS = 400
const DAY_MS = 86_400_000
const AGAIN_DELAY_MS = 10 * 60_000

export type Grade = 'again' | 'good' | 'easy'

export type Card = {
  id: string
  q: string
  a: string
  /** Days until next review (0 = relearning). */
  interval: number
  ease: number
  reps: number
  /** Epoch ms. */
  due: number
}

export type Deck = {
  id: string
  name: string
  createdAt: number
  cards: Card[]
}

export type StudyDraft = {
  source: string
  name: string
}

export type StudySession = {
  deckId: string
  queue: string[]
  flipped: boolean
  /** When true, grades advance the queue without changing SRS scheduling. */
  practice: boolean
  /** Original queue length for progress (N of M). */
  total: number
}

export const FLASHCARD_SYSTEM_PROMPT =
  'You write study flashcards. Reply ONLY with a JSON array of 5 to 12 objects like [{"q":"question","a":"short answer"}]. Questions must be self-contained; answers under 200 characters. No other text.'

export function buildFlashcardMessages(
  source: string,
): Array<{ role: 'user'; content: string }> {
  const text = source.trim()
  const clipped =
    text.length > MAX_SOURCE_CHARS
      ? text.slice(0, MAX_SOURCE_CHARS) + '…'
      : text
  return [
    {
      role: 'user',
      content: `Make flashcards from this material:\n\n${clipped}\n\nReply with a JSON array of {"q","a"} objects.`,
    },
  ]
}

const clip = (s: string) => s.trim().slice(0, MAX_FIELD_CHARS)

/** Tolerant parse: JSON array (fenced / embedded / loose keys) or "Q:/A:" lines. */
export function parseFlashcards(raw: string): Array<{ q: string; a: string }> {
  const text = raw.trim()
  const pairs: Array<{ q: string; a: string }> = []
  const start = text.indexOf('[')
  const end = text.lastIndexOf(']')
  if (start !== -1 && end > start) {
    try {
      const parsed: unknown = JSON.parse(text.slice(start, end + 1))
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (!item || typeof item !== 'object') continue
          const o = item as Record<string, unknown>
          const q = o.q ?? o.question ?? o.front
          const a = o.a ?? o.answer ?? o.back
          if (typeof q === 'string' && typeof a === 'string') {
            pairs.push({ q: clip(q), a: clip(a) })
          }
        }
      }
    } catch {
      /* fall through to Q:/A: lines */
    }
  }
  if (pairs.length === 0) {
    let q: string | null = null
    for (const line of text.split('\n')) {
      const mq = /^\s*(?:\d+[.)]\s*)?Q(?:uestion)?\s*[:.-]\s*(.+)$/i.exec(line)
      const ma = /^\s*A(?:nswer)?\s*[:.-]\s*(.+)$/i.exec(line)
      if (mq) q = mq[1]
      else if (ma && q) {
        pairs.push({ q: clip(q), a: clip(ma[1]) })
        q = null
      }
    }
  }
  const seen = new Set<string>()
  const out: Array<{ q: string; a: string }> = []
  for (const p of pairs) {
    if (!p.q || !p.a) continue
    const key = p.q.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(p)
    if (out.length === MAX_CARDS) break
  }
  return out
}

/** Rough live count of card objects while the model is still streaming. */
export function countStreamingCards(partial: string): number {
  const matches = partial.match(/"q"\s*:/gi)
  return matches ? matches.length : 0
}

let counter = 0
const uid = (prefix: string) =>
  `${prefix}-${Date.now().toString(36)}-${(counter++).toString(36)}-${Math.random().toString(36).slice(2, 6)}`

export function newCard(q: string, a: string, now = Date.now()): Card {
  return { id: uid('c'), q, a, interval: 0, ease: 2.5, reps: 0, due: now }
}

export function newDeck(
  name: string,
  pairs: Array<{ q: string; a: string }>,
  now = Date.now(),
): Deck {
  return {
    id: uid('d'),
    name: name.trim().slice(0, 80) || 'Untitled deck',
    createdAt: now,
    cards: pairs.map((p) => newCard(p.q, p.a, now)),
  }
}

/** SM-2-lite: again resets, good grows by ease, easy grows faster and raises ease. */
export function gradeCard(card: Card, grade: Grade, now = Date.now()): Card {
  if (grade === 'again') {
    return {
      ...card,
      reps: 0,
      interval: 0,
      ease: Math.max(1.3, +(card.ease - 0.2).toFixed(2)),
      due: now + AGAIN_DELAY_MS,
    }
  }
  const easy = grade === 'easy'
  const ease = easy ? +(card.ease + 0.15).toFixed(2) : card.ease
  let interval: number
  if (card.reps === 0) interval = easy ? 4 : 1
  else if (card.reps === 1) interval = easy ? 7 : 3
  else interval = Math.round(card.interval * ease * (easy ? 1.3 : 1))
  interval = Math.max(1, interval)
  return {
    ...card,
    reps: card.reps + 1,
    interval,
    ease,
    due: now + interval * DAY_MS,
  }
}

export const isDue = (card: Card, now = Date.now()) => card.due <= now

export const dueCards = (deck: Deck, now = Date.now()) =>
  deck.cards.filter((c) => isDue(c, now)).sort((a, b) => a.due - b.due)

export const dueCount = (deck: Deck, now = Date.now()) =>
  dueCards(deck, now).length

/** Earliest future due time, or null when every card is already due / empty. */
export function nextDueAt(deck: Deck, now = Date.now()): number | null {
  let soonest: number | null = null
  for (const c of deck.cards) {
    if (c.due <= now) continue
    if (soonest === null || c.due < soonest) soonest = c.due
  }
  return soonest
}

export function formatDueIn(due: number, now = Date.now()): string {
  const ms = Math.max(0, due - now)
  const mins = Math.round(ms / 60_000)
  if (mins < 1) return 'less than a minute'
  if (mins < 60) return `${mins} min`
  const hours = Math.round(mins / 60)
  if (hours < 48) return `${hours} hour${hours === 1 ? '' : 's'}`
  const days = Math.round(hours / 24)
  return `${days} day${days === 1 ? '' : 's'}`
}

export function renameDeck(deck: Deck, name: string): Deck {
  return { ...deck, name: name.trim().slice(0, 80) || 'Untitled deck' }
}

export function updateCard(
  deck: Deck,
  cardId: string,
  patch: { q?: string; a?: string },
): Deck {
  return {
    ...deck,
    cards: deck.cards.map((c) => {
      if (c.id !== cardId) return c
      return {
        ...c,
        q: patch.q !== undefined ? clip(patch.q) : c.q,
        a: patch.a !== undefined ? clip(patch.a) : c.a,
      }
    }),
  }
}

export function deleteCard(deck: Deck, cardId: string): Deck {
  return { ...deck, cards: deck.cards.filter((c) => c.id !== cardId) }
}

export function addCard(
  deck: Deck,
  q: string,
  a: string,
  now = Date.now(),
): Deck {
  const card = newCard(clip(q) || 'New question', clip(a) || 'New answer', now)
  return { ...deck, cards: [...deck.cards, card] }
}

export function deckToJson(deck: Deck): string {
  return JSON.stringify(
    { name: deck.name, cards: deck.cards.map(({ q, a }) => ({ q, a })) },
    null,
    2,
  )
}

/** Anki-importable TSV: question<TAB>answer, tabs/newlines flattened. */
export function deckToTsv(deck: Deck): string {
  const flat = (s: string) => s.replace(/[\t\r\n]+/g, ' ').trim()
  return deck.cards.map((c) => `${flat(c.q)}\t${flat(c.a)}`).join('\n') + '\n'
}

/** Parse a deck export (or bare card array) for import. */
export function parseDeckImport(
  raw: string,
): { name: string; cards: Array<{ q: string; a: string }> } | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      const cards = parseFlashcards(JSON.stringify(parsed))
      return cards.length ? { name: 'Imported deck', cards } : null
    }
    if (!parsed || typeof parsed !== 'object') return null
    const o = parsed as Record<string, unknown>
    const name = typeof o.name === 'string' ? o.name : 'Imported deck'
    const cards = Array.isArray(o.cards)
      ? parseFlashcards(JSON.stringify(o.cards))
      : []
    if (cards.length === 0) return null
    return { name, cards }
  } catch {
    const cards = parseFlashcards(raw)
    return cards.length ? { name: 'Imported deck', cards } : null
  }
}

const KEY = 'solid-free-chat-study-decks'
const DRAFT_KEY = 'solid-free-chat-study-draft'
const SESSION_KEY = 'solid-free-chat-study-session'

function sanitizeCard(v: unknown): Card | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  const num = (x: unknown, d: number) =>
    typeof x === 'number' && Number.isFinite(x) ? x : d
  if (typeof o.id !== 'string' || typeof o.q !== 'string') return null
  if (typeof o.a !== 'string') return null
  return {
    id: o.id,
    q: o.q,
    a: o.a,
    interval: Math.max(0, num(o.interval, 0)),
    ease: Math.max(1.3, num(o.ease, 2.5)),
    reps: Math.max(0, Math.floor(num(o.reps, 0))),
    due: num(o.due, 0),
  }
}

export function loadDecks(
  storage: Pick<Storage, 'getItem'> = localStorage,
): Deck[] {
  try {
    const raw = storage.getItem(KEY)
    if (!raw) return []
    const v: unknown = JSON.parse(raw)
    if (!Array.isArray(v)) return []
    const out: Deck[] = []
    for (const d of v) {
      if (!d || typeof d !== 'object') continue
      const o = d as Record<string, unknown>
      if (typeof o.id !== 'string' || typeof o.name !== 'string') continue
      const cards = Array.isArray(o.cards)
        ? o.cards.map(sanitizeCard).filter((c): c is Card => c !== null)
        : []
      out.push({
        id: o.id,
        name: o.name,
        createdAt: typeof o.createdAt === 'number' ? o.createdAt : 0,
        cards,
      })
    }
    return out
  } catch {
    return []
  }
}

export function saveDecks(
  decks: Deck[],
  storage: Pick<Storage, 'setItem'> = localStorage,
) {
  try {
    storage.setItem(KEY, JSON.stringify(decks))
  } catch {
    /* quota / unavailable */
  }
}

export function loadStudyDraft(
  storage: Pick<Storage, 'getItem'> = localStorage,
): StudyDraft {
  try {
    const raw = storage.getItem(DRAFT_KEY)
    if (!raw) return { source: '', name: '' }
    const v: unknown = JSON.parse(raw)
    if (!v || typeof v !== 'object') return { source: '', name: '' }
    const o = v as Record<string, unknown>
    return {
      source:
        typeof o.source === 'string' ? o.source.slice(0, MAX_SOURCE_CHARS) : '',
      name: typeof o.name === 'string' ? o.name.slice(0, 80) : '',
    }
  } catch {
    return { source: '', name: '' }
  }
}

export function saveStudyDraft(
  draft: StudyDraft,
  storage: Pick<Storage, 'setItem' | 'removeItem'> = localStorage,
) {
  try {
    if (!draft.source.trim() && !draft.name.trim()) {
      storage.removeItem(DRAFT_KEY)
      return
    }
    storage.setItem(
      DRAFT_KEY,
      JSON.stringify({
        source: draft.source.slice(0, MAX_SOURCE_CHARS),
        name: draft.name.slice(0, 80),
      }),
    )
  } catch {
    /* quota / unavailable */
  }
}

export function loadStudySession(
  storage: Pick<Storage, 'getItem'> = sessionStorage,
): StudySession | null {
  try {
    const raw = storage.getItem(SESSION_KEY)
    if (!raw) return null
    const v: unknown = JSON.parse(raw)
    if (!v || typeof v !== 'object') return null
    const o = v as Record<string, unknown>
    if (typeof o.deckId !== 'string' || !Array.isArray(o.queue)) return null
    const queue = o.queue.filter((id): id is string => typeof id === 'string')
    return {
      deckId: o.deckId,
      queue,
      flipped: o.flipped === true,
      practice: o.practice === true,
      total:
        typeof o.total === 'number' && Number.isFinite(o.total)
          ? Math.max(queue.length, Math.floor(o.total))
          : queue.length,
    }
  } catch {
    return null
  }
}

export function saveStudySession(
  session: StudySession | null,
  storage: Pick<Storage, 'setItem' | 'removeItem'> = sessionStorage,
) {
  try {
    if (!session || session.queue.length === 0) {
      storage.removeItem(SESSION_KEY)
      return
    }
    storage.setItem(SESSION_KEY, JSON.stringify(session))
  } catch {
    /* quota / unavailable */
  }
}
