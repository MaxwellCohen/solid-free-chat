import { describe, expect, it } from 'vitest'

import { mergeImportedChats } from './chat-export'
import { parseChatGptExport } from './chat-import'

const msg = (
  id: string,
  role: string,
  text: string,
  parent: string | null,
) => ({
  id,
  parent,
  message: {
    id,
    author: { role },
    create_time: 1700000000,
    content: { content_type: 'text', parts: [text] },
  },
})

const fixture = [
  {
    conversation_id: 'abc',
    title: 'Greeting',
    update_time: 1700000100,
    current_node: 'a2',
    mapping: {
      root: { id: 'root', parent: null, message: null },
      sys: msg('sys', 'system', 'hidden', 'root'),
      u1: msg('u1', 'user', 'Hi', 'sys'),
      a1: msg('a1', 'assistant', 'old branch', 'u1'),
      a2: msg('a2', 'assistant', 'Hello!', 'u1'),
    },
  },
]

describe('parseChatGptExport', () => {
  it('follows current_node parents and keeps user/assistant text only', () => {
    const r = parseChatGptExport(JSON.stringify(fixture))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const id = r.state.conversationOrder[0]
    expect(r.state.conversationsById[id].title).toBe('Greeting')
    const msgs = r.state.messagesByConversationId[id]
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant'])
    expect(msgs[1].parts).toEqual([{ type: 'text', content: 'Hello!' }])
  })
  it('keeps the words next to an image in a multimodal message', () => {
    const raw = [
      {
        title: 'Picture',
        current_node: 'u1',
        mapping: {
          root: { id: 'root', parent: null, message: null },
          u1: {
            id: 'u1',
            parent: 'root',
            message: {
              id: 'u1',
              author: { role: 'user' },
              create_time: 10,
              content: {
                content_type: 'multimodal_text',
                parts: [
                  'What is this?',
                  {
                    content_type: 'image_asset_pointer',
                    asset_pointer: 'file-service://x',
                  },
                ],
              },
            },
          },
        },
      },
    ]
    const r = parseChatGptExport(JSON.stringify(raw))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const id = r.state.conversationOrder[0]
    expect(r.state.messagesByConversationId[id][0].parts).toEqual([
      { type: 'text', content: 'What is this?' },
    ])
  })

  it('follows the newest branch when the export has no current_node', () => {
    const leaf = (id: string, text: string, time: number) => ({
      id,
      parent: 'root',
      message: {
        id,
        author: { role: 'assistant' },
        create_time: time,
        content: { content_type: 'text', parts: [text] },
      },
    })
    // The older leaf is last, so key order alone would pick the wrong branch.
    const raw = [
      {
        title: 'Branch',
        mapping: {
          root: { id: 'root', parent: null, message: null },
          newer: leaf('newer', 'new answer', 200),
          older: leaf('older', 'old answer', 100),
        },
      },
    ]
    const r = parseChatGptExport(JSON.stringify(raw))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const id = r.state.conversationOrder[0]
    expect(r.state.messagesByConversationId[id][0].parts).toEqual([
      { type: 'text', content: 'new answer' },
    ])
  })

  it('rejects non-ChatGPT and invalid input', () => {
    expect(parseChatGptExport('nope').ok).toBe(false)
    expect(parseChatGptExport('{"a":1}').ok).toBe(false)
    expect(parseChatGptExport('[]').ok).toBe(false)
  })
  it('merges without clobbering ids', () => {
    const r = parseChatGptExport(JSON.stringify(fixture))
    if (!r.ok) throw new Error('x')
    const once = mergeImportedChats(r.state, r.state, () => 'fresh')
    expect(once.addedIds).toEqual(['fresh'])
    expect(once.state.conversationOrder).toHaveLength(2)
  })
})
