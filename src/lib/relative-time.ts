const MINUTE = 60
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const WEEK = 7 * DAY

/**
 * Short relative label for a past timestamp (e.g. "3 min ago").
 * Future times and invalid values fall back to "just now".
 */
export function formatRelativeTime(then: number, now = Date.now()): string {
  if (!Number.isFinite(then) || !Number.isFinite(now)) return 'just now'
  const sec = Math.max(0, Math.round((now - then) / 1000))
  if (sec < 45) return 'just now'
  if (sec < 90) return '1 min ago'
  if (sec < HOUR) return `${Math.round(sec / MINUTE)} min ago`
  if (sec < HOUR * 1.5) return '1 hr ago'
  if (sec < DAY) return `${Math.round(sec / HOUR)} hr ago`
  if (sec < DAY * 1.5) return 'yesterday'
  if (sec < WEEK) return `${Math.round(sec / DAY)} days ago`
  const d = new Date(then)
  if (Number.isNaN(d.getTime())) return 'just now'
  const sameYear = d.getFullYear() === new Date(now).getFullYear()
  return d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  })
}
