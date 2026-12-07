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
