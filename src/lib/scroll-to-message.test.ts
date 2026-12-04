import { afterEach, describe, expect, it } from 'vitest'
import {
  peekPendingScroll,
  requestScrollToMessage,
  takePendingScroll,
} from './scroll-to-message'

afterEach(() => {
  while (takePendingScroll()) {
    /* drain */
  }
})

describe('scroll-to-message queue', () => {
  it('stores a pending id until taken', () => {
    requestScrollToMessage('m1')
    expect(peekPendingScroll()).toBe(true)
    expect(takePendingScroll()).toBe('m1')
    expect(peekPendingScroll()).toBe(false)
    expect(takePendingScroll()).toBeNull()
  })

  it('overwrites a previous pending id', () => {
    requestScrollToMessage('old')
    requestScrollToMessage('new')
    expect(takePendingScroll()).toBe('new')
  })
})
