import {
  base64UrlToBytes,
  MAX_SHARE_HASH_CHARS,
  bytesToBase64Url,
  gunzipBytes,
  gzipBytes,
} from './chat-share'
import type { Files } from './dev-workspace'

const PREFIX = 'w1.'

/** Longer links still open here, but chat and mail apps often cut them off. */
export const LONG_SHARE_LINK_CHARS = 8_000

/** True when the URL hash looks like a workspace share link. */
export function isWorkspaceHash(hash: string): boolean {
  return (hash.startsWith('#') ? hash.slice(1) : hash).startsWith(PREFIX)
}

/** Encodes workspace files as a gzip+base64url URL hash (`#w1.…`). */
export async function encodeWorkspace(files: Files): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(files))
  return `#${PREFIX}${bytesToBase64Url(await gzipBytes(bytes))}`
}

/** Whether `decodeWorkspace` would refuse a hash of this length. */
export function isShareHashTooLong(hash: string): boolean {
  return hash.length - 1 > MAX_SHARE_HASH_CHARS
}

export async function decodeWorkspace(hash: string): Promise<Files | null> {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash
  if (!raw.startsWith(PREFIX)) return null
  if (raw.length > MAX_SHARE_HASH_CHARS) return null
  try {
    const json = await gunzipBytes(base64UrlToBytes(raw.slice(PREFIX.length)))
    const parsed: unknown = JSON.parse(new TextDecoder().decode(json))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      return null
    const files: Files = {}
    for (const [path, content] of Object.entries(parsed)) {
      if (typeof content !== 'string') return null
      files[path] = content
    }
    return Object.keys(files).length ? files : null
  } catch {
    return null
  }
}
