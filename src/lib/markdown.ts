import { createHighlighter } from '@tanstack/highlight/core'
import { css } from '@tanstack/highlight/languages/css'
import { html as htmlLang } from '@tanstack/highlight/languages/html'
import { js } from '@tanstack/highlight/languages/js'
import { json } from '@tanstack/highlight/languages/json'
import { jsx } from '@tanstack/highlight/languages/jsx'
import { plaintext } from '@tanstack/highlight/languages/plaintext'
import { python } from '@tanstack/highlight/languages/python'
import { shell } from '@tanstack/highlight/languages/shell'
import { ts } from '@tanstack/highlight/languages/ts'
import { tsx } from '@tanstack/highlight/languages/tsx'
import { createTanStackMarkdownHighlighter } from '@tanstack/highlight/markdown'
import { streamingMarkdownExtension } from '@tanstack/markdown/extensions/streaming'
import { renderHtml } from '@tanstack/markdown/html'
import type { CodeHighlighter } from '@tanstack/markdown'

const highlighter = createHighlighter({
  languages: [plaintext, htmlLang, css, js, jsx, ts, tsx, shell, json, python],
})

const highlightMarkdownCode: CodeHighlighter =
  createTanStackMarkdownHighlighter(highlighter)

const streamingExtensions = [streamingMarkdownExtension()]

const HTTP_URL_RE = /^(https?:)?\/\//i
const TAG_RE =
  /<a href="([^"]*)"|<\/a>|<img src="([^"]*)"(?: alt="([^"]*)")?[^>]*>/gi
const LOCAL_BASE = 'https://local.invalid'

/** True unless the URL stays on this origin or is inline data (parsed the way a browser would). */
export function isRemoteUrl(src: string): boolean {
  try {
    const url = new URL(src, LOCAL_BASE)
    if (url.protocol === 'data:' || url.protocol === 'blob:') return false
    return url.origin !== LOCAL_BASE
  } catch {
    return true
  }
}

export function isHttpUrl(src: string): boolean {
  return HTTP_URL_RE.test(src)
}

/** Remote links open in a new tab; remote images become links (or plain text inside a link). */
function hardenHtml(html: string): string {
  if (!html.includes('<a ') && !html.includes('<img ')) return html
  let inLink = false
  return html.replace(
    TAG_RE,
    (tag: string, href?: string, src?: string, alt?: string) => {
      if (href !== undefined) {
        inLink = true
        return /^https?:\/\//i.test(href)
          ? `${tag} target="_blank" rel="noopener noreferrer"`
          : tag
      }
      if (src === undefined) {
        inLink = false
        return tag
      }
      if (!isRemoteUrl(src)) return tag
      const label = alt || 'image'
      return inLink || !isHttpUrl(src)
        ? label
        : `<a href="${src}" target="_blank" rel="noopener noreferrer">${label}</a>`
    },
  )
}

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/
const SVG_START_RE = /^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i
const SVG_END_RE = /<\/svg>/i

/**
 * Models often reply with a bare `<svg>…</svg>` instead of a ```svg fence.
 * Raw HTML is escaped by the renderer, so wrap such blocks in a fence; the
 * existing svg enhancer then draws them safely. An unclosed (streaming) SVG
 * gets an open fence so it shows as code until it completes.
 */
export function fenceBareSvg(source: string): string {
  if (!/<svg[\s>]/i.test(source)) return source
  const lines = source.split('\n')
  const out: string[] = []
  let fence: string | null = null
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const marker = FENCE_RE.exec(line)?.[1]
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length)
        fence = null
      out.push(line)
      continue
    }
    if (marker) {
      fence = marker
      out.push(line)
      continue
    }
    if (!SVG_START_RE.test(line)) {
      out.push(line)
      continue
    }
    const block: string[] = []
    let end = i
    let closed = false
    for (; end < lines.length; end++) {
      block.push(lines[end])
      if (SVG_END_RE.test(lines[end])) {
        closed = true
        break
      }
    }
    if (!closed) {
      out.push('```svg', ...block)
      break
    }
    // Text after </svg> on the closing line stays outside the fence.
    const last = block[block.length - 1]
    const cut = last.search(SVG_END_RE) + '</svg>'.length
    block[block.length - 1] = last.slice(0, cut)
    const rest = last.slice(cut).trim()
    out.push('```svg', ...block, '```')
    if (rest) out.push(rest)
    i = end
  }
  return out.join('\n')
}

/** Sync Markdown → HTML for chat (streaming-safe, Highlight fences). */
export function renderMarkdownToHtml(source: string): string {
  return hardenHtml(
    renderHtml(fenceBareSvg(source), {
      highlighter: highlightMarkdownCode,
      extensions: streamingExtensions,
      frontmatter: false,
      headingIds: false,
    }),
  )
}
