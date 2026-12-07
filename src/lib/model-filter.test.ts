import { describe, expect, it } from 'vitest'
import { filterModelOptions, modelOptionValue } from './model-filter'

const models = [
  {
    id: 'openrouter/free',
    name: 'Free Models Router',
    providerId: 'openrouter',
  },
  {
    id: 'meta-llama/llama-3.1-8b:free',
    name: 'Llama 3.1 8B',
    providerId: 'openrouter',
  },
  {
    id: 'qwen/qwen-2.5-72b:free',
    name: 'Qwen 2.5 72B',
    providerId: 'openrouter',
  },
  { id: 'llama-3.3-70b', name: 'Llama 3.3 70B', providerId: 'groq' },
]

describe('filterModelOptions', () => {
  it('returns every model for a blank query', () => {
    expect(filterModelOptions(models, '  ').items).toEqual(models)
  })

  it('matches name, id, or provider', () => {
    expect(filterModelOptions(models, 'qwen').items.map((m) => m.id)).toEqual([
      'qwen/qwen-2.5-72b:free',
    ])
    expect(filterModelOptions(models, 'LLAMA').items).toHaveLength(2)
    expect(filterModelOptions(models, 'groq').items.map((m) => m.id)).toEqual([
      'llama-3.3-70b',
    ])
  })

  it('keeps the current selection when it does not match', () => {
    const keep = modelOptionValue(models[0])
    const result = filterModelOptions(models, 'qwen', keep)
    expect(result.forced).toBe(true)
    expect(result.items.map((m) => m.id)).toEqual([
      'openrouter/free',
      'qwen/qwen-2.5-72b:free',
    ])
  })

  it('does not duplicate the selection when it already matches', () => {
    const keep = modelOptionValue(models[1])
    const result = filterModelOptions(models, 'llama', keep)
    expect(result.forced).toBe(false)
    expect(result.items.filter((m) => m.id === models[1].id)).toHaveLength(1)
  })
})
