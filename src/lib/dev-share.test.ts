import { describe, expect, it } from 'vitest'
import { MAX_SHARE_HASH_CHARS } from './chat-share'
import {
  decodeWorkspace,
  encodeWorkspace,
  isShareHashTooLong,
  isWorkspaceHash,
} from './dev-share'

describe('dev-share', () => {
  it('round-trips files', async () => {
    const files = { 'index.html': '<div id="app"></div>', 'main.js': 'a$&b' }
    expect(await decodeWorkspace(await encodeWorkspace(files))).toEqual(files)
  })
  it('rejects junk', async () => {
    expect(await decodeWorkspace('#w1.!!!')).toBeNull()
    expect(await decodeWorkspace('#other')).toBeNull()
  })

  it('rejects an oversized hash', async () => {
    expect(
      await decodeWorkspace(`#w1.${'A'.repeat(MAX_SHARE_HASH_CHARS)}`),
    ).toBeNull()
  })

  it('tells workspace links apart from other hashes', async () => {
    expect(isWorkspaceHash(await encodeWorkspace({ 'a.js': '' }))).toBe(true)
    expect(isWorkspaceHash('#w1.broken')).toBe(true)
    expect(isWorkspaceHash('w1.x')).toBe(true)
    expect(isWorkspaceHash('')).toBe(false)
    expect(isWorkspaceHash('#section')).toBe(false)
  })

  it('flags a hash that decodeWorkspace would refuse for its length', async () => {
    const tooLong = `#w1.${'A'.repeat(MAX_SHARE_HASH_CHARS)}`
    expect(isShareHashTooLong(tooLong)).toBe(true)
    expect(await decodeWorkspace(tooLong)).toBeNull()
    expect(isShareHashTooLong(await encodeWorkspace({ 'a.js': 'x' }))).toBe(
      false,
    )
  })
})
