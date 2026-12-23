import { afterEach, describe, expect, it, vi } from 'vitest'
import { seededRng } from './harness/random'
import {
  GALLERY_MAX_FAILURES,
  GALLERY_CONCURRENCY,
  buildGalleryRequest,
  createGallerySession,
  deleteGallerySession,
  extractSvg,
  galleryErrorKind,
  galleryErrorText,
  loadGalleryDraft,
  pruneEmptySessions,
  saveGalleryDraft,
  gallerySessionTitle,
  parseGalleryLibrary,
  parseSavedGallery,
  previewSvg,
  repairPartialSvg,
  runGallery,
  upsertGallerySession,
} from './gallery'
import type { GalleryRunner } from './gallery'

const svg = (title: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><title>${title}</title><rect width="512" height="512" fill="#123"/></svg>`

describe('gallery svg helpers', () => {
  it('extracts a complete svg and ensures xmlns', () => {
    const raw = '<svg viewBox="0 0 10 10"><title>t</title></svg>'
    expect(extractSvg(raw)).toContain('xmlns=')
    expect(extractSvg('nope')).toBeNull()
  })

  it('repairs a cut-off svg into well-formed xml', () => {
    const partial =
      '<svg viewBox="0 0 10 10"><title>Sun</title><g fill="#f00"><rect width="5" height="5"/><circle cx="1" cy="1" r'
    const fixed = repairPartialSvg(partial)!
    expect(fixed).toBe(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><title>Sun</title><g fill="#f00"><rect width="5" height="5"/></g></svg>`,
    )
    expect(repairPartialSvg('<svg viewBox="0 0')).toBeNull()
    expect(repairPartialSvg('<svg><title>Half a ti')).toBe(
      `<svg xmlns="http://www.w3.org/2000/svg"><title>Half a ti</title></svg>`,
    )
  })

  it('previews incomplete svg by closing the tag', () => {
    const partial = '<svg viewBox="0 0 10 10"><circle cx="1" cy="1" r="1"'
    const preview = previewSvg(partial)
    expect(preview).toContain('xmlns=')
    expect(preview?.endsWith('</svg>')).toBe(true)
    expect(extractSvg(partial)).toBeNull()
  })
})

describe('gallery requests', () => {
  it('builds a fresh-thread prompt with seeded randomization', () => {
    const a = buildGalleryRequest({
      prompt: 'cats',
      n: 1,
      previousTitles: ['Old'],
      rng: seededRng(42),
    })
    const b = buildGalleryRequest({
      prompt: 'cats',
      n: 1,
      previousTitles: ['Old'],
      rng: seededRng(42),
    })
    const c = buildGalleryRequest({
      prompt: 'cats',
      n: 1,
      previousTitles: ['Old'],
      rng: seededRng(99),
    })
    expect(a.prompt).toEqual(b.prompt)
    expect(a.prompt).not.toEqual(c.prompt)
    expect(a.system).toContain('brand-new request')
    expect(a.prompt).toMatch(/Variation seed: \d+/)
    expect(a.prompt).toContain('Mood:')
    expect(a.prompt).toContain('Already in the gallery')
  })

  it('titles sessions from the prompt', () => {
    expect(gallerySessionTitle('  hello  world  ')).toBe('hello world')
    expect(gallerySessionTitle('x'.repeat(60)).endsWith('…')).toBe(true)
  })
})

describe('gallery library', () => {
  it('parses legacy flat arrays', () => {
    const items = parseSavedGallery(
      JSON.stringify([
        { id: '1', n: 1, svg: svg('A'), title: 'A', prompt: 'p' },
        { id: 'bad' },
      ]),
    )
    expect(items).toHaveLength(1)
    expect(items[0]?.title).toBe('A')
  })

  it('parses a library and upserts / deletes sessions', () => {
    const s1 = createGallerySession('lighthouses', () => 's1')
    s1.items = [
      {
        id: 'i1',
        n: 1,
        prompt: 'lighthouses',
        title: 'A',
        svg: svg('A'),
        status: 'done',
      },
    ]
    let lib = upsertGallerySession({ sessions: [], currentId: null }, s1)
    expect(lib.currentId).toBe('s1')
    const s2 = createGallerySession('cats', () => 's2')
    lib = upsertGallerySession(lib, s2)
    expect(lib.sessions.map((s) => s.id)).toEqual(['s2', 's1'])
    lib = deleteGallerySession(lib, 's2')
    expect(lib.currentId).toBe('s1')
    expect(parseGalleryLibrary(JSON.stringify(lib)).sessions).toHaveLength(1)
  })
})

describe('runGallery', () => {
  it('draws several pieces in parallel with live previews', async () => {
    let active = 0
    let maxActive = 0
    const runner: GalleryRunner = async function* (_req, signal) {
      active++
      maxActive = Math.max(maxActive, active)
      yield '<svg viewBox="0 0 512 512"><title>P'
      await Promise.resolve()
      if (signal.aborted) return
      yield 'iece</title><rect width="512" height="512" fill="#abc"/></svg>'
      active--
    }
    const updates: string[][] = []
    const ac = new AbortController()
    const res = await runGallery({
      prompt: 'theme',
      items: [],
      runner,
      signal: ac.signal,
      concurrency: GALLERY_CONCURRENCY,
      pauseMs: 0,
      now: (() => {
        let t = 0
        return () => (t += 200)
      })(),
      newId: (() => {
        let i = 0
        return () => `id-${++i}`
      })(),
      sleep: async () => {},
      onUpdate: (items) => {
        updates.push(items.map((i) => `${i.status}:${i.svg ? 'svg' : ''}`))
        if (items.filter((i) => i.status === 'done').length >= 3) ac.abort()
      },
    })
    expect(maxActive).toBeGreaterThan(1)
    expect(
      res.items.filter((i) => i.status === 'done').length,
    ).toBeGreaterThanOrEqual(1)
    expect(
      updates.some((u) => u.some((x) => x.startsWith('drawing:svg'))),
    ).toBe(true)
  })

  it('hangs up once </svg> arrives and salvages cut-off pictures', async () => {
    const signals: AbortSignal[] = []
    let calls = 0
    let trailingRead = false
    const runner: GalleryRunner = async function* (_req, signal) {
      signals.push(signal)
      calls++
      if (calls === 1) {
        yield svg('Whole')
        trailingRead = true
        yield ' Hope you like it!'
      } else {
        // Cut off mid-path, but plenty drawn already.
        yield `<svg viewBox="0 0 512 512"><title>Cut</title><g>${'<rect width="9" height="9" fill="#123"/>'.repeat(20)}<path d="M0 0 L`
      }
    }
    const ac = new AbortController()
    const res = await runGallery({
      prompt: 'theme',
      items: [],
      runner,
      signal: ac.signal,
      concurrency: 1,
      sleep: async () => {},
      onUpdate: (items) => {
        if (items.filter((i) => i.status === 'done').length >= 2) ac.abort()
      },
    })
    expect(trailingRead).toBe(false)
    expect(signals[0].aborted).toBe(true)
    const done = res.items.filter((i) => i.status === 'done')
    expect(done.map((i) => i.title)).toEqual(['Whole', 'Cut'])
    expect(done[1].svg.endsWith('</g></svg>')).toBe(true)
  })

  it('stops after too many consecutive failures', async () => {
    const runner: GalleryRunner = async function* () {
      yield ''
      throw new Error('boom')
    }
    const res = await runGallery({
      prompt: 'theme',
      items: [],
      runner,
      signal: new AbortController().signal,
      concurrency: 1,
      pauseMs: 0,
      sleep: async () => {},
      onUpdate: () => {},
      newId: (() => {
        let i = 0
        return () => `f-${++i}`
      })(),
    })
    expect(res.error).toBeTruthy()
    expect(res.items).toEqual([])
  })
})

describe('runGallery wait notes', () => {
  const picture = '<svg viewBox="0 0 1 1"><title>T</title></svg>'
  const collect = async (waiters: number) => {
    const ac = new AbortController()
    const statuses: string[] = []
    let started = 0
    const runner: GalleryRunner = async function* (_req, _signal, onNote) {
      const mine = ++started
      if (mine <= waiters) onNote?.('Rate limited, retrying in 4s…')
      await new Promise((r) => setTimeout(r, 5))
      onNote?.('')
      yield picture
    }
    await runGallery({
      prompt: 'theme',
      items: [],
      runner,
      signal: ac.signal,
      concurrency: 2,
      pauseMs: 0,
      sleep: async () => {},
      onStatus: (s) => statuses.push(s),
      onUpdate: (items) => {
        if (items.filter((i) => i.status === 'done').length >= 2) ac.abort()
      },
    })
    return statuses
  }

  it('shows why the run is held up when every picture is waiting', async () => {
    expect(await collect(2)).toContain('Rate limited, retrying in 4s…')
  })

  it('goes back to the drawing label once a picture is drawing', async () => {
    const statuses = await collect(1)
    // Picture 1 starts alone and waits; picture 2 then starts drawing.
    const waitAt = statuses.indexOf('Rate limited, retrying in 4s…')
    expect(waitAt).toBeGreaterThanOrEqual(0)
    expect(statuses.slice(waitAt + 1)[0]).toMatch(/^Drawing #1–#2/)
  })
})

/** Fails a few ms after starting, so parallel slots fail together. */
const failing = (message: string, status?: number): GalleryRunner =>
  // eslint-disable-next-line require-yield -- fails before any text
  async function* () {
    await new Promise((r) => setTimeout(r, 5))
    throw Object.assign(new Error(message), status ? { status } : {})
  }

function run(runner: GalleryRunner, concurrency = 4) {
  const sleeps: number[] = []
  let calls = 0
  const counted: GalleryRunner = (req, signal) => {
    calls++
    return runner(req, signal)
  }
  let i = 0
  return runGallery({
    prompt: 'theme',
    items: [],
    runner: counted,
    signal: new AbortController().signal,
    concurrency,
    pauseMs: 0,
    sleep: async (ms) => {
      if (ms > 0) sleeps.push(ms)
    },
    onUpdate: () => {},
    newId: () => `e-${++i}`,
  }).then((res) => ({ res, sleeps, calls: () => calls }))
}

describe('gallery errors', () => {
  it('explains each kind of failure in plain words', () => {
    const err = (m: string, status?: number) =>
      Object.assign(new Error(m), status ? { status } : {})
    expect(galleryErrorText(err('Rate limit exceeded', 429))).toMatch(
      /rate limited right now/,
    )
    expect(galleryErrorText(err('nope', 401))).toMatch(/key was rejected/)
    expect(galleryErrorKind(err('No auth credentials found'))).toBe('auth')
    expect(galleryErrorText(new TypeError('Failed to fetch'))).toBe(
      'Could not reach OpenRouter. Check your connection.',
    )
    expect(
      galleryErrorText(err('Model did not return a complete SVG'), 4),
    ).toBe(
      'This model did not return a picture 4 times in a row. Try another model.',
    )
    expect(galleryErrorText(err('boom'))).toMatch(/^Drawing failed: /)
  })

  it('stops at once when the key is rejected', async () => {
    const { res, sleeps, calls } = await run(failing('No auth', 401))
    expect(res.error).toMatch(/key was rejected/)
    expect(calls()).toBeLessThanOrEqual(4)
    expect(sleeps).toEqual([])
  })

  it('says it is finishing the pictures already started after giving up', async () => {
    const statuses: string[] = []
    let started = 0
    const runner: GalleryRunner = async function* () {
      const first = ++started === 1
      await new Promise((r) => setTimeout(r, first ? 5 : 30))
      if (first) throw Object.assign(new Error('No auth'), { status: 401 })
      yield '<svg viewBox="0 0 1 1"><title>Late</title></svg>'
    }
    const res = await runGallery({
      prompt: 'theme',
      items: [],
      runner,
      signal: new AbortController().signal,
      concurrency: 2,
      pauseMs: 0,
      sleep: async () => {},
      onStatus: (st) => statuses.push(st),
      onUpdate: () => {},
    })
    expect(res.error).toMatch(/key was rejected/)
    expect(statuses).toContain(
      'Stopping: finishing the picture already started…',
    )
    // The picture already started still arrives.
    expect(res.items.filter((i) => i.status === 'done')).toHaveLength(1)
  })

  it('Finish draws the pictures already started and starts no more', async () => {
    const statuses: string[] = []
    const finish = new AbortController()
    let started = 0
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const runner: GalleryRunner = async function* () {
      const n = ++started
      await gate
      yield `<svg viewBox="0 0 1 1"><title>P${n}</title></svg>`
    }
    const running = runGallery({
      prompt: 'theme',
      items: [],
      runner,
      signal: new AbortController().signal,
      finish: finish.signal,
      concurrency: 3,
      pauseMs: 0,
      sleep: async () => {},
      onStatus: (st) => statuses.push(st),
      onUpdate: () => {},
    })
    await new Promise((r) => setTimeout(r, 5))
    expect(started).toBe(3)
    finish.abort()
    await new Promise((r) => setTimeout(r, 5))
    expect(statuses.at(-1)).toBe('Finishing the 3 pictures already started…')
    release()
    const res = await running
    expect(res.error).toBeUndefined()
    expect(started).toBe(3)
    expect(res.items.map((i) => i.status)).toEqual(['done', 'done', 'done'])
  })

  it('Finish during a retry wait ends the run without starting more', async () => {
    const finish = new AbortController()
    let started = 0
    const runner: GalleryRunner = async function* () {
      if (++started > 0)
        throw Object.assign(new Error('Upstream error'), { status: 500 })
      yield ''
    }
    const res = await runGallery({
      prompt: 'theme',
      items: [],
      runner,
      signal: new AbortController().signal,
      finish: finish.signal,
      concurrency: 1,
      pauseMs: 0,
      // The first retry wait is where Finish is pressed.
      sleep: async () => finish.abort(),
      onUpdate: () => {},
    })
    expect(started).toBe(1)
    expect(res.error).toBeUndefined()
    expect(res.items).toEqual([])
  })

  it('counts a wave of parallel 429s as one failure and backs off', async () => {
    const { res, sleeps, calls } = await run(failing('Rate limit', 429))
    expect(res.error).toMatch(/rate limited right now/)
    // Before: four parallel 429s gave up at once with no waiting.
    expect(calls()).toBeGreaterThan(4)
    // One wait, one more round, then stop: the request pool retries too.
    expect(calls()).toBeLessThanOrEqual(8)
    expect(new Set(sleeps)).toEqual(new Set([15_000]))
  })
})

describe('gallery library helpers', () => {
  it('drops unused threads and fixes the current id', () => {
    const used = { ...createGallerySession('cats'), id: 'used' }
    const empty = { ...createGallerySession(''), id: 'empty' }
    const lib = { sessions: [empty, used], currentId: 'empty' }
    expect(pruneEmptySessions(lib)).toEqual({
      sessions: [used],
      currentId: null,
    })
    const clean = { sessions: [used], currentId: 'used' }
    expect(pruneEmptySessions(clean)).toBe(clean)
  })
})

describe('gallery draft', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('round-trips the typed theme and model', () => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    })
    expect(loadGalleryDraft()).toEqual({ prompt: '', model: '' })
    saveGalleryDraft({ prompt: 'storms', model: 'openrouter\nx:free' })
    expect(loadGalleryDraft()).toEqual({
      prompt: 'storms',
      model: 'openrouter\nx:free',
    })
    store.set([...store.keys()][0], '{not json')
    expect(loadGalleryDraft()).toEqual({ prompt: '', model: '' })
  })

  it('does not throw without storage', () => {
    vi.stubGlobal('localStorage', undefined)
    expect(loadGalleryDraft()).toEqual({ prompt: '', model: '' })
    expect(() => saveGalleryDraft({ prompt: 'a', model: 'b' })).not.toThrow()
  })
})

describe('runGallery with a model that never answers', () => {
  it('hangs up on silent pictures and says the model stopped responding', async () => {
    let hungUp = 0
    // Holds the request open, as a provider sending only keep-alives does.
    const silent: GalleryRunner =
      // eslint-disable-next-line require-yield -- never sends any text
      async function* (_req, signal) {
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            hungUp++
            reject(new DOMException('Aborted', 'AbortError'))
          })
        })
      }
    const seen: number[] = []
    const res = await runGallery({
      prompt: 'theme',
      items: [],
      runner: silent,
      signal: new AbortController().signal,
      concurrency: 2,
      pauseMs: 0,
      quietMs: 15,
      sleep: async () => {},
      onUpdate: (items) => seen.push(items.length),
    })
    expect(res.error).toBe(
      'The model stopped responding. Press Start to try again, or pick another model.',
    )
    expect(res.items).toEqual([])
    expect(hungUp).toBeGreaterThanOrEqual(GALLERY_MAX_FAILURES)
    expect(seen.at(-1)).toBe(0)
  })

  it('keeps a picture that is slow but still sending', async () => {
    const slow: GalleryRunner = async function* () {
      for (const part of [
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">',
        '<title>Slow</title><rect width="10" height="10"/>',
        '</svg>',
      ]) {
        await new Promise((r) => setTimeout(r, 10))
        yield part
      }
    }
    const ac = new AbortController()
    const res = await runGallery({
      prompt: 'theme',
      items: [],
      runner: slow,
      signal: ac.signal,
      concurrency: 1,
      pauseMs: 0,
      quietMs: 25,
      sleep: async () => {},
      onUpdate: (items) => {
        if (items.some((i) => i.status === 'done')) ac.abort()
      },
    })
    expect(res.error).toBeUndefined()
    expect(res.items.map((i) => i.title)).toEqual(['Slow'])
  })
})
