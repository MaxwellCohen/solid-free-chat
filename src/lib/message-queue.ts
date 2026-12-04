export type QueuePreviewInput = {
  text: string
  imageCount: number
  fileCount: number
}

const PREVIEW_CHARS = 160

/** One-line description of a message waiting to send. */
export function queuePreview(input: QueuePreviewInput): string {
  const text = input.text.replace(/\s+/g, ' ').trim()
  const clipped =
    text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS - 1)}…` : text
  const extras: string[] = []
  if (input.imageCount === 1) extras.push('1 image')
  else if (input.imageCount > 1) extras.push(`${input.imageCount} images`)
  if (input.fileCount === 1) extras.push('1 PDF')
  else if (input.fileCount > 1) extras.push(`${input.fileCount} PDFs`)
  if (clipped && extras.length > 0) return `${clipped} · ${extras.join(', ')}`
  if (clipped) return clipped
  return extras.join(', ')
}

/**
 * Send a queued message only after a run finishes cleanly.
 * A tool-only reply that still needs a nudge should finish that first;
 * a failed run stays queued so the user can retry the failure.
 */
export function shouldFlushQueue(input: {
  finished: boolean
  hasError: boolean
  willNudge: boolean
  hasQueue: boolean
}): boolean {
  return input.finished && !input.hasError && !input.willNudge && input.hasQueue
}
