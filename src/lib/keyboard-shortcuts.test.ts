import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CHAT_SHORTCUTS,
  findMatchingShortcut,
  formatShortcutChord,
  isMacPlatform,
  matchesShortcut,
  modKey,
} from './keyboard-shortcuts'

afterEach(() => vi.unstubAllGlobals())

function keyEvent(
  key: string,
  init: Partial<KeyboardEvent> & { metaKey?: boolean; ctrlKey?: boolean } = {},
): KeyboardEvent {
  return {
    key,
    metaKey: !!init.metaKey,
    ctrlKey: !!init.ctrlKey,
    shiftKey: !!init.shiftKey,
    altKey: !!init.altKey,
  } as KeyboardEvent
}

describe('isMacPlatform / modKey', () => {
  it('detects Mac from userAgentData or platform', () => {
    vi.stubGlobal('navigator', { userAgentData: { platform: 'macOS' } })
    expect(isMacPlatform()).toBe(true)
    expect(modKey(keyEvent('k', { metaKey: true }))).toBe(true)
    expect(modKey(keyEvent('k', { ctrlKey: true }))).toBe(false)

    vi.stubGlobal('navigator', { platform: 'Win32' })
    expect(isMacPlatform()).toBe(false)
    expect(modKey(keyEvent('k', { ctrlKey: true }))).toBe(true)
  })
})

describe('matchesShortcut / findMatchingShortcut', () => {
  it('matches Mod+K on Mac and rejects Ctrl+K there', () => {
    vi.stubGlobal('navigator', { userAgentData: { platform: 'macOS' } })
    const chord = { key: 'k', mod: true }
    expect(matchesShortcut(keyEvent('k', { metaKey: true }), chord)).toBe(true)
    expect(matchesShortcut(keyEvent('k', { ctrlKey: true }), chord)).toBe(false)
    expect(
      findMatchingShortcut(keyEvent('k', { metaKey: true }))?.id,
    ).toBe('commandPalette')
  })

  it('requires shift when the chord asks for it', () => {
    vi.stubGlobal('navigator', { platform: 'Win32' })
    const chord = { key: 'o', mod: true, shift: true }
    expect(
      matchesShortcut(keyEvent('o', { ctrlKey: true, shiftKey: true }), chord),
    ).toBe(true)
    expect(matchesShortcut(keyEvent('o', { ctrlKey: true }), chord)).toBe(false)
  })
})

describe('formatShortcutChord', () => {
  it('formats Mac and non-Mac chords', () => {
    vi.stubGlobal('navigator', { userAgentData: { platform: 'macOS' } })
    expect(formatShortcutChord({ key: 'k', mod: true })).toBe('⌘K')
    expect(formatShortcutChord({ key: 'Escape' })).toBe('Esc')

    vi.stubGlobal('navigator', { platform: 'Linux' })
    expect(formatShortcutChord({ key: 'k', mod: true, shift: true })).toBe(
      'Ctrl+Shift+K',
    )
  })

  it('lists the shared registry', () => {
    expect(CHAT_SHORTCUTS.some((s) => s.id === 'newChat')).toBe(true)
  })
})
