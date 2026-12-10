import { describe, expect, it } from 'vitest'
import {
  arenaDisabledReason,
  clearArenaDraft,
  loadArenaDraft,
  saveArenaDraft,
} from './arena-persist'
import type { ArenaColumn } from './arena'

function mem() {
  const m = new Map<string, string>()
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  }
}

describe('arenaDisabledReason', () => {
  it('explains missing prompt, picks, and duplicates', () => {
    expect(
      arenaDisabledReason({
        running: false,
        prompt: '',
        targetCount: 0,
        pickCount: 0,
      }),
    ).toMatch(/prompt/i)
    expect(
      arenaDisabledReason({
        running: false,
        prompt: 'hi',
        targetCount: 1,
        pickCount: 1,
      }),
    ).toMatch(/two models/i)
    expect(
      arenaDisabledReason({
        running: false,
        prompt: 'hi',
        targetCount: 1,
        pickCount: 2,
      }),
    ).toMatch(/different/i)
    expect(
      arenaDisabledReason({
        running: false,
        prompt: 'hi',
        targetCount: 2,
        pickCount: 2,
      }),
    ).toBeNull()
  })
})

describe('arena draft persistence', () => {
  it('round-trips prompt, picks, and finished columns', () => {
    const s = mem()
    const col: ArenaColumn = {
      target: { providerId: 'openrouter', modelId: 'a' },
      status: 'done',
      text: 'hello',
      elapsedMs: 12,
    }
    saveArenaDraft(
      {
        prompt: 'p',
        picks: ['openrouter\na', 'openrouter\nb', ''],
        ranPrompt: 'p',
        columns: [col],
        votedModelId: 'a',
      },
      s,
    )
    expect(loadArenaDraft(s)).toMatchObject({
      prompt: 'p',
      picks: ['openrouter\na', 'openrouter\nb', ''],
      votedModelId: 'a',
      columns: [{ status: 'done', text: 'hello' }],
    })
  })

  it('marks in-flight columns stopped on restore', () => {
    const s = mem()
    saveArenaDraft(
      {
        prompt: 'p',
        picks: ['', '', ''],
        ranPrompt: 'p',
        columns: [
          {
            target: { providerId: 'openrouter', modelId: 'a' },
            status: 'running',
            text: 'partial',
            elapsedMs: 3,
          },
        ],
        votedModelId: null,
      },
      s,
    )
    expect(loadArenaDraft(s).columns[0].status).toBe('stopped')
  })

  it('clears empty drafts', () => {
    const s = mem()
    saveArenaDraft(
      {
        prompt: '',
        picks: ['', '', ''],
        ranPrompt: '',
        columns: [],
        votedModelId: null,
      },
      s,
    )
    expect(s.getItem('solid-free-chat:arena-draft-v1')).toBeNull()
    saveArenaDraft(
      {
        prompt: 'x',
        picks: ['', '', ''],
        ranPrompt: '',
        columns: [],
        votedModelId: null,
      },
      s,
    )
    clearArenaDraft(s)
    expect(loadArenaDraft(s).prompt).toBe('')
  })
})
