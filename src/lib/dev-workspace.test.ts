import { describe, expect, it } from 'vitest'
import {
  buildWorkspace,
  createWorkspaceTools,
  normalizePath,
  PREVIEW_BRIDGE,
  formatBuildError,
  previewTabDocument,
} from './dev-workspace'
import type { Files, WorkspaceStore } from './dev-workspace'

describe('normalizePath', () => {
  it('normalizes relative paths', () => {
    expect(normalizePath('src//./a.js')).toBe('src/a.js')
    expect(normalizePath('/main.js')).toBe('main.js')
    expect(normalizePath('..\\a.js', 'src')).toBe('a.js')
  })

  it('rejects empty paths and escapes from the workspace root', () => {
    expect(normalizePath('')).toBeUndefined()
    expect(normalizePath('.')).toBeUndefined()
    expect(normalizePath('../secret')).toBeUndefined()
    expect(normalizePath('a/../../b')).toBeUndefined()
  })

  it('resolves against a base directory', () => {
    expect(normalizePath('./util.js', 'src/lib')).toBe('src/lib/util.js')
    expect(normalizePath('../util.js', 'src/lib')).toBe('src/util.js')
  })
})

function makeStore(initial: Files): WorkspaceStore & { files: () => Files } {
  let files = { ...initial }
  return {
    files: () => files,
    write: (path, content) => {
      files = { ...files, [path]: content }
    },
    remove: (path) => {
      const { [path]: _gone, ...rest } = files
      files = rest
    },
    build: () => Promise.resolve({ ok: true, html: '', warnings: [] }),
  }
}

type Runnable = {
  name: string
  execute: (input: unknown) => Promise<unknown> | unknown
}

function toolByName(tools: unknown[], name: string): Runnable {
  const tool = (tools as Runnable[]).find((t) => t.name === name)
  if (!tool) throw new Error(`no tool ${name}`)
  return tool
}

describe('workspace tools', () => {
  it('writes, reads, lists and deletes files', async () => {
    const store = makeStore({ 'main.js': 'a' })
    const tools = createWorkspaceTools(store)

    await toolByName(tools, 'write_file').execute({
      path: './src/x.js',
      content: 'b',
    })
    expect(store.files()['src/x.js']).toBe('b')

    expect(
      await toolByName(tools, 'read_file').execute({ path: 'src/x.js' }),
    ).toEqual({
      ok: true,
      content: 'b',
    })
    expect(await toolByName(tools, 'read_file').execute({})).toEqual({
      ok: true,
      files: ['main.js', 'src/x.js'],
    })

    await toolByName(tools, 'delete_file').execute({ path: 'src/x.js' })
    expect('src/x.js' in store.files()).toBe(false)
  })

  it('does not treat prototype properties as files', async () => {
    const tools = createWorkspaceTools(makeStore({}))
    for (const path of ['constructor', 'toString']) {
      expect(await toolByName(tools, 'read_file').execute({ path })).toEqual({
        ok: false,
        error: `No such file: ${path}`,
      })
      expect(await toolByName(tools, 'delete_file').execute({ path })).toEqual({
        ok: false,
        error: 'No such file.',
      })
    }
  })

  it('refuses paths outside the workspace', async () => {
    const store = makeStore({})
    const tools = createWorkspaceTools(store)
    expect(
      await toolByName(tools, 'write_file').execute({
        path: '../x',
        content: 'b',
      }),
    ).toEqual({ ok: false, error: 'Invalid path.' })
    expect(Object.keys(store.files())).toHaveLength(0)
  })
})

describe('buildWorkspace', () => {
  it('ignores inherited properties when looking for index.html and the entry', async () => {
    expect(await buildWorkspace({})).toEqual({
      ok: false,
      errors: ['Missing index.html.'],
    })
    const result = await buildWorkspace({ 'index.html': '<html></html>' })
    expect(result.ok).toBe(false)
  })
})

describe('previewTabDocument', () => {
  it('keeps the project inside a sandboxed frame without same-origin access', () => {
    const doc = previewTabDocument('<p title="a&b">hi</p><script>x()</script>')
    const sandbox = /sandbox="([^"]*)"/.exec(doc)?.[1] ?? ''
    expect(sandbox).toContain('allow-scripts')
    expect(sandbox).not.toContain('allow-same-origin')
    // The project's markup only appears escaped, inside srcdoc.
    expect(doc).not.toContain('<script>x()')
    expect(doc).toContain(
      'srcdoc="&lt;p title=&quot;a&amp;b&quot;&gt;hi&lt;/p&gt;&lt;script&gt;x()&lt;/script&gt;"',
    )
  })
})

describe('preview bridge', () => {
  it('prints objects readably and forwards Escape', () => {
    expect(PREVIEW_BRIDGE).toContain('JSON.stringify(v)')
    expect(PREVIEW_BRIDGE).toContain("send('key', ['Escape'])")
    // Must stay valid JavaScript: it is injected into every preview.
    expect(() => new Function(PREVIEW_BRIDGE)).not.toThrow()
  })
})

describe('formatBuildError', () => {
  it('names the file and line without bundler jargon', () => {
    expect(
      formatBuildError({
        text: 'Unexpected ";"',
        location: { file: 'ws:src/a.js', line: 3 },
      }),
    ).toBe('src/a.js line 3: Unexpected ";"')
    expect(formatBuildError({ text: 'Boom', location: null })).toBe('Boom')
  })
})
