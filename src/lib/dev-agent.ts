import { classifyChatError } from './chat-error'
import { normalizePath } from './dev-workspace'
import type { Files } from './dev-workspace'

/** A plain-language message for a failed agent run. */
export function describeAgentError(
  error: unknown,
  providerName = 'OpenRouter',
): string {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : ''
  if (
    /support tool use|tool calling|function calling|tools? (?:is|are) not supported|does(?: not|n't) support tools/i.test(
      message,
    )
  ) {
    return "This model can't use tools, so it can't edit files. Pick another model and send again."
  }
  if (/high demand|overloaded|try again later|\b50[23]\b/i.test(message)) {
    return 'This model is busy right now. Wait a moment or pick another model, then send again.'
  }
  const info = classifyChatError(error, { providerName })
  switch (info.kind) {
    case 'auth':
      return `${providerName} rejected your API key. Reconnect ${providerName} on the Chat page, then send again.`
    case 'rate-limit':
      return info.retryAfterSeconds !== undefined
        ? `${info.detail} Free models are often busy; another model may work now.`
        : 'Too many requests right now. Wait a moment or pick another model, then send again.'
    case 'credits':
      return `This model needs ${providerName} credits. Pick a free model, then send again.`
    case 'model-unavailable':
      return 'This model is not available right now. Pick another model and send again.'
    case 'network':
      return `Could not reach ${providerName}. Check your connection, then send again.`
    default:
      // A reply the app could not read arrives as a dump of JSON: say so plainly.
      if (/^\s*[{[]/.test(message) || message.length > 240)
        return 'The model sent a reply the app could not read. Send again, or pick another model.'
      return message
        ? `The agent stopped with an error: ${message}`
        : 'The agent stopped with an error. Send again to retry.'
  }
}

export type NameCheck =
  { ok: true; path: string } | { ok: false; error: string }

/** Validates a typed file name; `renaming` is the file's current path, if any. */
export function checkFileName(
  name: string,
  files: Files,
  renaming?: string,
): NameCheck {
  if (!name.trim()) return { ok: false, error: 'Enter a file name.' }
  const path = normalizePath(name.trim())
  if (!path || /[<>:"|?*\s]/.test(path)) {
    return {
      ok: false,
      error: 'Use a simple path like src/util.js (no spaces or "..").',
    }
  }
  if (path !== renaming && Object.hasOwn(files, path))
    return { ok: false, error: `${path} already exists.` }
  return { ok: true, path }
}

export interface AgentTurn {
  role: 'user' | 'assistant'
  content: string
}

const MAX_TURNS = 8
const MAX_TURN_CHARS = 2_000

/** Earlier turns (trimmed) plus the new request, so follow-ups have context. */
export function buildAgentMessages(
  turns: AgentTurn[],
  input: string,
): AgentTurn[] {
  const recent = turns.slice(-MAX_TURNS).map((t) => ({
    role: t.role,
    content:
      t.content.length > MAX_TURN_CHARS
        ? `${t.content.slice(0, MAX_TURN_CHARS)}…`
        : t.content,
  }))
  // The API expects the history to start with a user turn.
  while (recent.length > 0 && recent[0].role !== 'user') recent.shift()
  return [...recent, { role: 'user', content: input }]
}

/** Tells the model what exists now; files change between turns by hand too. */
export function workspaceContext(files: Files): string {
  const paths = Object.keys(files).sort()
  return paths.length > 0
    ? `Files in the workspace right now: ${paths.join(', ')}. Read a file before changing it.`
    : 'The workspace has no files right now.'
}

/** Short label for a tool call the agent has started. */
export function toolStartLabel(toolName: string): string {
  switch (toolName) {
    case 'write_file':
      return 'Writing a file…'
    case 'read_file':
      return 'Reading files…'
    case 'delete_file':
      return 'Deleting a file…'
    case 'build':
      return 'Building…'
    default:
      return 'Working…'
  }
}

/** One-line summary of what a finished run changed. */
export function summarizeActivity(activity: string[]): string {
  const wrote = new Set<string>()
  const deleted = new Set<string>()
  for (const a of activity) {
    if (a.startsWith('wrote ')) wrote.add(a.slice(6))
    else if (a.startsWith('deleted ')) deleted.add(a.slice(8))
  }
  const list = (s: Set<string>) => {
    const all = [...s]
    return all.length > 4
      ? `${all.slice(0, 3).join(', ')} and ${all.length - 3} more`
      : all.join(', ')
  }
  const parts: string[] = []
  if (wrote.size > 0) parts.push(`wrote ${list(wrote)}`)
  if (deleted.size > 0) parts.push(`deleted ${list(deleted)}`)
  return parts.length > 0 ? parts.join('; ') : 'no files changed'
}
