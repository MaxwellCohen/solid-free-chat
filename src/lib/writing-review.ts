export type ReviewKind = 'clarity' | 'style' | 'grammar' | 'structure' | 'tone'

export type ReviewComment = {
  id: string
  kind: ReviewKind
  quote: string
  comment: string
  suggestion?: string
}

export type ReviewFocus = 'editor' | 'copy-edit' | 'critique'

export type ReviewDraft = {
  text: string
  focus: ReviewFocus
}

export type ReviewUndoEntry = {
  text: string
  comments: ReviewComment[]
}

const KINDS: ReviewKind[] = ['clarity', 'style', 'grammar', 'structure', 'tone']
const FOCUSES: ReviewFocus[] = ['editor', 'copy-edit', 'critique']
const MAX_DRAFT_CHARS = 100_000
const DRAFT_KEY = 'solid-free-chat-review-draft'

const FOCUS_INSTRUCTIONS: Record<ReviewFocus, string> = {
  editor:
    'Act as a developmental editor: flow, argument, structure, and reader engagement.',
  'copy-edit':
    'Act as a copy editor: grammar, spelling, punctuation, word choice, and consistency.',
  critique:
    'Act as a tough but fair critic: weak claims, vague language, filler, and missed opportunities.',
}

export function buildReviewSystemPrompt(focus: ReviewFocus): string {
  return [
    'You review blog posts and other writing. ' + FOCUS_INSTRUCTIONS[focus],
    'Respond with ONLY a JSON array (no prose, no code fences). Each item:',
    '{"kind":"clarity|style|grammar|structure|tone","quote":"<exact, verbatim substring of the text>","comment":"<brief explanation>","suggestion":"<optional replacement for the quote>"}',
    'Rules: quotes must be copied exactly and be short (a phrase or sentence); prefer 5-15 high-value items; omit suggestion when no direct rewrite applies.',
  ].join('\n')
}

/** Extracts the first JSON array from model output and keeps well-formed items. */
export function parseReviewComments(raw: string): ReviewComment[] {
  return readReviewComments(raw) ?? []
}

/**
 * Like `parseReviewComments`, but null when the reply holds no readable list
 * of comments (prose, cut-off JSON, unknown fields), so the page does not
 * mistake an unreadable reply for "no issues found".
 */
export function readReviewComments(raw: string): ReviewComment[] | null {
  const start = raw.indexOf('[')
  const end = raw.lastIndexOf(']')
  if (start === -1 || end <= start) return null
  let data: unknown
  try {
    data = JSON.parse(raw.slice(start, end + 1))
  } catch {
    return null
  }
  if (!Array.isArray(data)) return null
  const out: ReviewComment[] = []
  for (const item of data) {
    if (!item || typeof item !== 'object') continue
    const { kind, quote, comment, suggestion } = item as Record<string, unknown>
    if (typeof quote !== 'string' || !quote || typeof comment !== 'string')
      continue
    out.push({
      id: `c${out.length}`,
      kind: KINDS.includes(kind as ReviewKind) ? (kind as ReviewKind) : 'style',
      quote,
      comment,
      ...(typeof suggestion === 'string' ? { suggestion } : {}),
    })
  }
  // Items there, but none in the asked-for shape: not the same as no issues.
  return data.length > 0 && out.length === 0 ? null : out
}

export type ReviewSegment =
  | { type: 'text'; text: string }
  | { type: 'mark'; text: string; comment: ReviewComment }

/** Splits text into plain and annotated segments; comments whose quote is missing or overlaps an earlier one are dropped. */
export function segmentText(
  text: string,
  comments: ReviewComment[],
): { segments: ReviewSegment[]; unmatched: ReviewComment[] } {
  const located: { start: number; end: number; comment: ReviewComment }[] = []
  const unmatched: ReviewComment[] = []
  for (const comment of comments) {
    const start = text.indexOf(comment.quote)
    const end = start + comment.quote.length
    if (start === -1 || located.some((l) => start < l.end && end > l.start)) {
      unmatched.push(comment)
    } else {
      located.push({ start, end, comment })
    }
  }
  located.sort((a, b) => a.start - b.start)
  const segments: ReviewSegment[] = []
  let pos = 0
  for (const { start, end, comment } of located) {
    if (start > pos)
      segments.push({ type: 'text', text: text.slice(pos, start) })
    segments.push({ type: 'mark', text: text.slice(start, end), comment })
    pos = end
  }
  if (pos < text.length) segments.push({ type: 'text', text: text.slice(pos) })
  return { segments, unmatched }
}

/** Replaces the first occurrence of the comment's quote with its suggestion. */
export function applySuggestion(text: string, comment: ReviewComment): string {
  if (comment.suggestion === undefined) return text
  const i = text.indexOf(comment.quote)
  if (i === -1) return text
  return (
    text.slice(0, i) + comment.suggestion + text.slice(i + comment.quote.length)
  )
}

/**
 * Apply every comment that has a suggestion, in order. Quotes that no longer
 * match after an earlier edit are skipped (comment still removed from the list).
 */
export function acceptAllSuggestions(
  text: string,
  comments: ReviewComment[],
): { text: string; remaining: ReviewComment[]; applied: number } {
  let next = text
  let applied = 0
  const remaining: ReviewComment[] = []
  for (const c of comments) {
    if (c.suggestion === undefined) {
      remaining.push(c)
      continue
    }
    const before = next
    next = applySuggestion(next, c)
    if (next !== before) applied += 1
  }
  return { text: next, remaining, applied }
}

export function loadReviewDraft(
  storage: Pick<Storage, 'getItem'> = localStorage,
): ReviewDraft {
  try {
    const raw = storage.getItem(DRAFT_KEY)
    if (!raw) return { text: '', focus: 'editor' }
    const v: unknown = JSON.parse(raw)
    if (!v || typeof v !== 'object') return { text: '', focus: 'editor' }
    const o = v as Record<string, unknown>
    const focus =
      typeof o.focus === 'string' && FOCUSES.includes(o.focus as ReviewFocus)
        ? (o.focus as ReviewFocus)
        : 'editor'
    return {
      text: typeof o.text === 'string' ? o.text.slice(0, MAX_DRAFT_CHARS) : '',
      focus,
    }
  } catch {
    return { text: '', focus: 'editor' }
  }
}

export function saveReviewDraft(
  draft: ReviewDraft,
  storage: Pick<Storage, 'setItem' | 'removeItem'> = localStorage,
) {
  try {
    if (!draft.text.trim()) {
      storage.removeItem(DRAFT_KEY)
      return
    }
    storage.setItem(
      DRAFT_KEY,
      JSON.stringify({
        text: draft.text.slice(0, MAX_DRAFT_CHARS),
        focus: draft.focus,
      }),
    )
  } catch {
    /* quota / unavailable */
  }
}
