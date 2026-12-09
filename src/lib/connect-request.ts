import { loadStoredApiKey } from './openrouter-key-storage'
import { PROVIDERS } from './providers'

const CONNECT_REQUEST_KEY = 'solid-free-chat:connect-request'

let pending = false

/** Ask the chat page to open its "connect a provider" dialog once it mounts. */
export function requestConnectModal() {
  pending = true
  try {
    sessionStorage.setItem(CONNECT_REQUEST_KEY, '1')
  } catch {
    /* private mode / unavailable */
  }
}

export function takeConnectRequest(): boolean {
  let was = pending
  pending = false
  try {
    if (sessionStorage.getItem(CONNECT_REQUEST_KEY) === '1') {
      sessionStorage.removeItem(CONNECT_REQUEST_KEY)
      was = true
    }
  } catch {
    /* ignore */
  }
  return was
}

/** True when a key is saved for any provider (browser only). */
export function hasAnyApiKey(): boolean {
  return PROVIDERS.some((p) => !!loadStoredApiKey(p.id).key.trim())
}

/** True when a key is saved for this provider (browser only). */
export function hasApiKeyFor(providerId: string): boolean {
  return !!loadStoredApiKey(providerId).key.trim()
}
