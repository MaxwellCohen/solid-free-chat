import { describe, expect, it } from 'vitest'
import {
  loadRoundtableDraft,
  roundtableDisabledReason,
  saveRoundtableDraft,
} from './roundtable-persist'

function mem() {
  const m = new Map<string, string>()
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  }
}

describe('roundtableDisabledReason', () => {
  it('explains topic, personas, and model', () => {
    expect(
      roundtableDisabledReason({
        running: false,
        topic: '',
        personaCount: 0,
        hasModel: false,
        minPersonas: 2,
      }),
    ).toMatch(/topic/i)
    expect(
      roundtableDisabledReason({
        running: false,
        topic: 't',
        personaCount: 1,
        hasModel: true,
        minPersonas: 2,
      }),
    ).toMatch(/2 personas/i)
    expect(
      roundtableDisabledReason({
        running: false,
        topic: 't',
        personaCount: 2,
        hasModel: false,
        minPersonas: 2,
      }),
    ).toMatch(/model/i)
    expect(
      roundtableDisabledReason({
        running: false,
        topic: 't',
        personaCount: 2,
        hasModel: true,
        minPersonas: 2,
      }),
    ).toBeNull()
  })
})

describe('roundtable draft persistence', () => {
  it('round-trips setup and transcript', () => {
    const s = mem()
    saveRoundtableDraft(
      {
        topic: 'Tea?',
        picked: ['pirate-captain', 'stoic-philosopher'],
        rounds: 3,
        model: 'openrouter\nm',
        started: {
          topic: 'Tea?',
          personas: [
            {
              id: 'pirate-captain',
              emoji: 'P',
              name: 'Pirate',
              tagline: '',
              instructions: 'Arr',
            },
          ],
          providerId: 'openrouter',
          modelId: 'm',
        },
        transcript: [
          {
            id: '1',
            speaker: 'pirate-captain',
            text: 'Ahoy',
            status: 'done',
          },
        ],
        remaining: [],
      },
      s,
    )
    const loaded = loadRoundtableDraft(s)
    expect(loaded.topic).toBe('Tea?')
    expect(loaded.picked).toEqual(['pirate-captain', 'stoic-philosopher'])
    expect(loaded.rounds).toBe(3)
    expect(loaded.started?.modelId).toBe('m')
    expect(loaded.transcript[0].text).toBe('Ahoy')
  })

  it('stops running turns on restore', () => {
    const s = mem()
    saveRoundtableDraft(
      {
        topic: 't',
        picked: [],
        rounds: 2,
        model: '',
        started: null,
        transcript: [
          {
            id: '1',
            speaker: 'a',
            text: 'partial',
            status: 'running',
          },
        ],
        remaining: [1],
      },
      s,
    )
    expect(loadRoundtableDraft(s).transcript[0].status).toBe('stopped')
  })

  it('drops a turn cut off before its first word instead of calling it done', () => {
    const s = mem()
    saveRoundtableDraft(
      {
        topic: 't',
        picked: [],
        rounds: 1,
        model: '',
        started: null,
        transcript: [
          { id: '1', speaker: 'a', text: 'Hi', status: 'done' },
          { id: '2', speaker: 'b', text: '', status: 'running' },
        ],
        remaining: [1],
      },
      s,
    )
    const loaded = loadRoundtableDraft(s)
    expect(loaded.transcript.map((t) => t.id)).toEqual(['1'])
    expect(loaded.remaining).toEqual([1])
  })
})
