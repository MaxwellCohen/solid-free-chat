import { describe, expect, it } from 'vitest'
import {
  FREE_MODELS_ROUTER_ID,
  ensureFreeModelsRouterInOptions,
  isFreePricing,
  isFreeTextChatModel,
  isTextChatModel,
  modelSupportsDocumentInput,
  modelSupportsImageInput,
  modelSupportsTools,
  toFreeTextChatOptions,
} from './chat-models'
import type { ChatModelOption, OpenRouterUserModelRow } from './chat-models'

describe('isFreePricing', () => {
  it('requires every scalar to be zero', () => {
    expect(isFreePricing({ prompt: '0', completion: 0 })).toBe(true)
    expect(isFreePricing({ prompt: 0, completion: 0.001 })).toBe(false)
    expect(isFreePricing({})).toBe(false)
    expect(isFreePricing({ prompt: null })).toBe(false)
    expect(isFreePricing({ prompt: [0] })).toBe(false)
  })
})

describe('isTextChatModel', () => {
  it('allows missing modalities and requires text when listed', () => {
    expect(isTextChatModel({})).toBe(true)
    expect(
      isTextChatModel({
        input_modalities: ['text', 'image'],
        output_modalities: ['text'],
      }),
    ).toBe(true)
    expect(
      isTextChatModel({
        input_modalities: ['image'],
        output_modalities: ['text'],
      }),
    ).toBe(false)
  })
})

describe('toFreeTextChatOptions', () => {
  const free: OpenRouterUserModelRow = {
    id: 'acme/free',
    name: 'Acme Free',
    pricing: { prompt: '0', completion: '0' },
    architecture: { input_modalities: ['text'], output_modalities: ['text'] },
    supported_parameters: ['tools'],
    context_length: 8192,
  }
  const paid: OpenRouterUserModelRow = {
    id: 'acme/paid',
    name: 'Acme Paid',
    pricing: { prompt: '0.001', completion: '0' },
    architecture: { input_modalities: ['text'], output_modalities: ['text'] },
  }

  it('filters, maps, and sorts free text chat models', () => {
    expect(isFreeTextChatModel(free)).toBe(true)
    expect(isFreeTextChatModel(paid)).toBe(false)
    const options = toFreeTextChatOptions([paid, free])
    expect(options).toHaveLength(1)
    expect(options[0]).toMatchObject({
      id: 'acme/free',
      name: 'Acme Free',
      supportsTools: true,
      contextLength: 8192,
    })
  })
})

describe('ensureFreeModelsRouterInOptions', () => {
  it('prepends the router when missing and keeps API copy first', () => {
    const rest: ChatModelOption[] = [{ id: 'a/b', name: 'B' }]
    const withRouter = ensureFreeModelsRouterInOptions(rest)
    expect(withRouter[0].id).toBe(FREE_MODELS_ROUTER_ID)
    expect(withRouter[0].name).toBe('Free Models Router')

    const fromApi: ChatModelOption[] = [
      { id: FREE_MODELS_ROUTER_ID, name: 'Router From API' },
      ...rest,
    ]
    expect(ensureFreeModelsRouterInOptions(fromApi)[0].name).toBe(
      'Router From API',
    )
  })
})

describe('model capability helpers', () => {
  it('treats missing modalities as allowed', () => {
    expect(modelSupportsImageInput(undefined)).toBe(true)
    expect(modelSupportsDocumentInput(undefined)).toBe(true)
    expect(modelSupportsImageInput(['text'])).toBe(false)
    expect(modelSupportsDocumentInput(['document'])).toBe(true)
  })

  it('lets unknown tool support through', () => {
    expect(modelSupportsTools(undefined)).toBe(true)
    expect(modelSupportsTools({ id: 'x', name: 'X' })).toBe(true)
    expect(
      modelSupportsTools({ id: 'x', name: 'X', supportsTools: false }),
    ).toBe(false)
  })
})
