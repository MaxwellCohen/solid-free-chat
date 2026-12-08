import { describe, expect, it } from 'vitest'
import { fenceBareSvg, renderMarkdownToHtml } from './markdown'

describe('renderMarkdownToHtml hardening', () => {
  it('opens http(s) links in a new tab safely', () => {
    const html = renderMarkdownToHtml('[a](https://x.com)')
    expect(html).toContain(
      '<a href="https://x.com" target="_blank" rel="noopener noreferrer"',
    )
  })

  it('replaces remote images with links', () => {
    const html = renderMarkdownToHtml(
      '![pic](https://e.com/a.png) ![p2](//e.com/b.png)',
    )
    expect(html).not.toContain('<img')
    expect(html).toContain(
      '<a href="https://e.com/a.png" target="_blank" rel="noopener noreferrer">pic</a>',
    )
    expect(html).toContain('href="//e.com/b.png"')
  })

  it('falls back to "image" when alt is empty', () => {
    expect(renderMarkdownToHtml('![](https://e.com/a.png)')).toContain(
      'rel="noopener noreferrer">image</a>',
    )
  })

  it('keeps relative images and never emits remote data: sources', () => {
    expect(renderMarkdownToHtml('![r](/x.png)')).toContain('<img src="/x.png"')
    expect(renderMarkdownToHtml('![d](data:image/png;base64,AAA)')).not.toMatch(
      /https?:/,
    )
  })

  it('leaves code content escaped and untouched', () => {
    const html = renderMarkdownToHtml(
      '```html\n<img src="https://e.com/x">\n```\n\n`<a href="https://z">`',
    )
    expect(html).not.toContain('<img')
    expect(html).not.toContain('target=')
  })

  it('keeps special characters in alt text escaped', () => {
    const html = renderMarkdownToHtml('![a"<b>&](https://e.com/a.png)')
    expect(html).not.toContain('<b>')
    expect(html).toContain('&lt;b&gt;')
    expect(html).toContain('&quot;')
  })

  it('keeps one link when an image is inside a link', () => {
    const html = renderMarkdownToHtml(
      '[![Build](https://img.shields.io/x.svg)](https://github.com/o/r)',
    )
    expect(html.match(/<a /g)).toHaveLength(1)
    expect(html).toContain('>Build</a>')
  })

  it('drops images whose URL only looks local', () => {
    for (const src of [
      '\\\\evil.example/p',
      '/\\evil.example/p',
      'http:evil.example/p',
    ]) {
      const html = renderMarkdownToHtml(`![x](${src})`)
      expect(html).not.toContain('<img')
      expect(html).not.toContain('<a ')
    }
  })
})

describe('fenceBareSvg', () => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">\n  <rect width="10" height="10"/>\n</svg>'

  it('wraps a bare svg in an svg fence', () => {
    expect(fenceBareSvg(`Here:\n\n${svg}\n\nDone`)).toBe(
      'Here:\n\n```svg\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">\n  <rect width="10" height="10"/>\n</svg>\n```\n\nDone',
    )
    expect(renderMarkdownToHtml(svg)).toContain('data-lang="svg"')
  })

  it('leaves fenced svg alone', () => {
    const src = '```xml\n' + svg + '\n```'
    expect(fenceBareSvg(src)).toBe(src)
  })

  it('opens a fence for an unfinished (streaming) svg', () => {
    expect(fenceBareSvg('<svg viewBox="0 0 1 1">\n  <rect')).toBe(
      '```svg\n<svg viewBox="0 0 1 1">\n  <rect',
    )
  })

  it('ignores inline svg mentions inside prose', () => {
    const src = 'Use an <svg> element.'
    expect(fenceBareSvg(src)).toBe(src)
  })
})
