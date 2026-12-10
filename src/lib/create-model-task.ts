/**
 * Page state for "ask a model, show progress, show the result or the error".
 * One task runs at a time; starting a new one cancels the previous one.
 * See docs/adding-a-feature.md.
 */
import { createSignal, onCleanup } from 'solid-js'

import { modelErrorMessage } from './model-run'
import type { ModelTarget } from './model-run'

export type ModelTaskContext = {
  /** Pass to `runModelText` / `streamModel` as `signal`. */
  signal: AbortSignal
  /** Pass to `runModelText` / `streamModel` as `onNote`. */
  onNote: (note: string) => void
  /** True once this run was stopped or replaced; skip state updates then. */
  stale: () => boolean
}

export type ModelTaskOutcome<T> =
  | { status: 'done'; value: T }
  | { status: 'stopped' }
  | { status: 'failed'; message: string }

export function createModelTask() {
  const [running, setRunning] = createSignal(false)
  const [note, setNote] = createSignal('')
  const [error, setError] = createSignal('')
  let current: AbortController | undefined

  const stop = () => {
    current?.abort()
    current = undefined
    setRunning(false)
    setNote('')
  }

  async function run<T>(
    target: ModelTarget,
    job: (ctx: ModelTaskContext) => Promise<T>,
  ): Promise<ModelTaskOutcome<T>> {
    current?.abort()
    const controller = new AbortController()
    current = controller
    const stale = () => controller.signal.aborted || current !== controller
    setRunning(true)
    setError('')
    setNote('')
    try {
      const value = await job({
        signal: controller.signal,
        onNote: (text) => {
          if (!stale()) setNote(text)
        },
        stale,
      })
      return stale() ? { status: 'stopped' } : { status: 'done', value }
    } catch (e) {
      if (stale()) return { status: 'stopped' }
      const message = modelErrorMessage(e, target.providerId)
      setError(message)
      return { status: 'failed', message }
    } finally {
      if (current === controller) {
        current = undefined
        setRunning(false)
        setNote('')
      }
    }
  }

  onCleanup(stop)

  return {
    /** A request is in flight. */
    running,
    /** Why nothing has arrived yet, e.g. "Rate limited, retrying in 4s…". */
    note,
    /** Friendly failure text for a `role="alert"` element; '' when none. */
    error,
    setError,
    run,
    stop,
  }
}
