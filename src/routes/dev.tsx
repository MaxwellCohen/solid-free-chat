import { createFileRoute } from '@tanstack/solid-router'
import { maybe } from '../lib/nullable'
import { Errored, For, Show, createSignal, onSettled } from 'solid-js'

import { ApiKeyNotice } from '../components/ApiKeyNotice'
import { ChatErrorFallback } from '../components/chat/ChatErrorFallback'
import { DevBottomPanel } from '../components/dev/DevBottomPanel'
import type { ConsoleEntry, PanelTab } from '../components/dev/DevBottomPanel'
import { DevFileTree } from '../components/dev/DevFileTree'
import { DevPreviewToolbar } from '../components/dev/DevPreviewToolbar'
import type { PreviewWidth } from '../components/dev/DevPreviewToolbar'
import { DevTabs } from '../components/dev/DevTabs'
import { DevTemplateMenu } from '../components/dev/DevTemplateMenu'
import {
  modelErrorInfo,
  routerFallbackFor,
  streamModel,
} from '../lib/model-run'
import { ModelSelect } from '../components/ModelSelect'
import { hasAnyApiKey } from '../lib/connect-request'
import {
  loadToolModelSelection,
  storeToolModelSelection,
} from '../lib/model-options'
import type { ModelSelection } from '../lib/model-options'
import {
  buildAgentMessages,
  checkFileName,
  describeAgentError,
  summarizeActivity,
  toolStartLabel,
  workspaceContext,
} from '../lib/dev-agent'
import type { AgentTurn } from '../lib/dev-agent'
import { loadDraft, sameFiles, saveDraft } from '../lib/dev-draft'
import {
  deleteWorkspace,
  loadWorkspaces,
  modifiedPaths,
  popSnapshot,
  pushSnapshot,
  saveWorkspace,
} from '../lib/dev-history'
import type { Snapshot } from '../lib/dev-history'
import {
  LONG_SHARE_LINK_CHARS,
  decodeWorkspace,
  encodeWorkspace,
  isShareHashTooLong,
  isWorkspaceHash,
} from '../lib/dev-share'
import { DEV_TEMPLATES, getTemplateFiles } from '../lib/dev-templates'
import { loadStoredApiKey } from '../lib/openrouter-key-storage'
import { getProvider } from '../lib/providers'
import {
  DEV_SYSTEM_PROMPT,
  STARTER_FILES,
  buildWorkspace,
  createWorkspaceTools,
  normalizePath,
  previewTabDocument,
} from '../lib/dev-workspace'
import type { Files } from '../lib/dev-workspace'

export const Route = createFileRoute('/dev')({
  head: () => ({ meta: [{ title: 'Dev workspace · Solid Free Chat' }] }),
  component: Dev,
})

const SPLIT_KEY = 'dev-split'
/** Waits before asking a busy model to finish a run it broke off. */
const DEV_RESUME_WAITS_MS = [4_000, 10_000]
// A stream with no word, tool call or queue note for this long has stalled:
// end the run instead of counting up forever. Long, because slow free models
// can think quietly for a minute or more before they answer.
const DEV_QUIET_MS = 180_000
const DEV_QUIET_MESSAGE =
  'The model stopped responding, so the run was ended. Send again, or pick another model.'
const btn =
  'border-border text-foreground rounded-lg border px-3 py-1.5 text-sm font-medium disabled:opacity-50'

function Dev() {
  // The file list is client-only state; rendering it during SSR mismatches hydration.
  const [modelSel, setModelSel] = createSignal<ModelSelection>({
    providerId: 'openrouter',
    modelId: 'openrouter/free',
  })
  onSettled(() => {
    setModelSel(loadToolModelSelection())
  })
  const [mounted, setMounted] = createSignal(false)
  const [hasKey, setHasKey] = createSignal(true)
  const [files, setFiles] = createSignal<Files>({ ...STARTER_FILES })
  const [selected, setSelected] = createSignal('main.js')
  const [buildErrors, setBuildErrors] = createSignal<string[]>([])
  const [previewHtml, setPreviewHtml] = createSignal('')
  const [consoleEntries, setConsoleEntries] = createSignal<ConsoleEntry[]>([])
  const [panelTab, setPanelTab] = createSignal<PanelTab>('console')
  const [history, setHistory] = createSignal<Snapshot[]>([])
  const [activity, setActivity] = createSignal<string[]>([])
  const [openTabs, setOpenTabs] = createSignal<string[]>(['main.js'])
  const [baseline, setBaseline] = createSignal<Files>({ ...STARTER_FILES })
  const [previewWidth, setPreviewWidth] = createSignal<PreviewWidth>('full')
  const [saved, setSaved] = createSignal<string[]>([])
  const [prompt, setPrompt] = createSignal('')
  const [reply, setReply] = createSignal('')
  const [error, setError] = createSignal('')
  // After a busy-model failure: the request to send again with the router.
  const [routerRetry, setRouterRetry] = createSignal<{
    input: string
    target: ModelSelection
  } | null>(null)
  const [notice, setNotice] = createSignal('')
  const [running, setRunning] = createSignal(false)
  const [status, setStatus] = createSignal('')
  const [elapsed, setElapsed] = createSignal(0)
  const [shareLink, setShareLink] = createSignal('')
  const [fullscreen, setFullscreen] = createSignal(false)
  const [split, setSplit] = createSignal(50)
  let abort: AbortController | undefined
  let frame: HTMLIFrameElement | undefined
  let pane: HTMLDivElement | undefined
  let layout: HTMLElement | undefined
  let editor: HTMLTextAreaElement | undefined
  let promptBox: HTMLTextAreaElement | undefined
  let bottomPanel: HTMLDivElement | undefined
  let editTimer: ReturnType<typeof setTimeout> | undefined
  let draftTimer: ReturnType<typeof setTimeout> | undefined
  let noticeTimer: ReturnType<typeof setTimeout> | undefined
  let tick: ReturnType<typeof setInterval> | undefined
  // Mirrors readable synchronously (tools mid-turn, the draft writer).
  let current: Files = { ...STARTER_FILES }
  let currentSplit = 50
  let busy = false
  let snapshotId = 0
  let buildId = 0
  // Bumped by every commit so a slow hash decode can't clobber newer edits.
  let loadId = 0
  // Nothing is written to the draft until the stored one has been read.
  let draftReady = false
  let draftWarned = false
  // Escape, then Tab, leaves the editor instead of indenting.
  let leaveEditor = false
  // Earlier requests and replies, so a follow-up has context.
  let turns: AgentTurn[] = []

  /** Shows a status line; short-lived ones clear themselves. */
  const say = (text: string, sticky = false) => {
    clearTimeout(noticeTimer)
    setNotice(text)
    if (text && !sticky) noticeTimer = setTimeout(() => setNotice(''), 8_000)
  }

  const writeDraft = () => {
    clearTimeout(draftTimer)
    draftTimer = undefined
    if (!draftReady) return
    const ok = saveDraft({
      files: current,
      selected: selected(),
      openTabs: openTabs(),
      prompt: promptBox?.value ?? prompt(),
    })
    if (!ok && !draftWarned) {
      draftWarned = true
      say(
        'This browser would not keep a copy of your work, so a reload will lose it. Use Share to keep a link.',
        true,
      )
    }
  }

  const queueDraft = () => {
    if (!draftReady) return
    clearTimeout(draftTimer)
    draftTimer = setTimeout(writeDraft, 400)
  }

  const commit = (next: Files) => {
    loadId++
    current = next
    setFiles(next)
    queueDraft()
  }

  const build = async () => {
    const id = ++buildId
    const result = await buildWorkspace(current)
    if (id !== buildId) return result
    if (result.ok) {
      setBuildErrors([])
      setConsoleEntries([])
      setPreviewHtml(result.html)
      setBaseline({ ...current })
      if (panelTab() === 'errors') setPanelTab('console')
    } else {
      setBuildErrors(result.errors)
      setPanelTab('errors')
    }
    return result
  }

  const open = (path: string) => {
    setSelected(path)
    setOpenTabs((t) => (t.includes(path) ? t : [...t, path]))
    queueDraft()
  }

  const syncSelection = () => {
    const paths = Object.keys(current).sort()
    const tabs = openTabs().filter((p) => p in current)
    setOpenTabs(tabs)
    if (!(selected() in current)) {
      const next = tabs.at(0) ?? paths.at(0) ?? ''
      setSelected(next)
      if (next && !tabs.includes(next)) setOpenTabs([...tabs, next])
    }
  }

  const snapshot = (label: string) => {
    const id = ++snapshotId
    // Copied now: the updater may run after `current` has moved on.
    const snap = { id, label, at: Date.now(), files: { ...current } }
    setHistory((h) => pushSnapshot(h, snap))
    return id
  }

  const replaceFiles = (next: Files, label: string) => {
    snapshot(label)
    commit(next)
    syncSelection()
    // The last reply described files that are no longer on screen.
    setReply('')
    void build()
  }

  const exitFullscreen = () => {
    if (!fullscreen()) return
    setFullscreen(false)
    if (document.fullscreenElement) void document.exitFullscreen()
  }

  onSettled(() => {
    setMounted(true)
    setHasKey(hasAnyApiKey())
    try {
      const stored = Number(localStorage.getItem(SPLIT_KEY))
      if (stored >= 20 && stored <= 80) {
        currentSplit = stored
        setSplit(stored)
      }
    } catch {
      /* storage blocked: keep the default */
    }
    try {
      setSaved(Object.keys(loadWorkspaces()).sort())
    } catch {
      /* storage blocked */
    }

    const draft = loadDraft()
    if (draft) {
      commit(draft.files)
      setSelected(draft.selected)
      setOpenTabs(
        draft.openTabs.length > 0
          ? draft.openTabs
          : draft.selected
            ? [draft.selected]
            : [],
      )
      setPrompt(draft.prompt)
    }

    void (async () => {
      const hash = location.hash
      if (isWorkspaceHash(hash)) {
        const startLoad = loadId
        const decoded = await decodeWorkspace(hash).catch(() => null)
        // Drop the hash so a reload brings back the user's edits, not the link's files.
        window.history.replaceState(
          window.history.state,
          '',
          location.pathname + location.search,
        )
        const shared: Files = Object.fromEntries(
          Object.entries(decoded ?? {}).flatMap(([path, content]) => {
            const safe = normalizePath(path)
            return safe ? [[safe, content]] : []
          }),
        )
        if (Object.keys(shared).length === 0) {
          say(
            'That share link is broken or incomplete, so it could not be opened. Ask for a fresh link.',
            true,
          )
        } else if (startLoad === loadId) {
          let message = 'Opened the shared project. It is now your own copy.'
          if (
            !sameFiles(current, shared) &&
            !sameFiles(current, STARTER_FILES) &&
            !DEV_TEMPLATES.some((t) => sameFiles(current, t.files))
          ) {
            const name = `Backup ${new Date().toLocaleString()}`
            try {
              setSaved(Object.keys(saveWorkspace(name, current)).sort())
              message = `Opened the shared project. Your earlier work was saved as "${name}" (see Load workspace).`
            } catch {
              /* nothing more we can do */
            }
          }
          commit(shared)
          const paths = Object.keys(shared).sort()
          // Open on the code, not the HTML shell.
          const first =
            paths.find((p) => /^main\.[jt]sx?$/.test(p)) ?? paths[0] ?? ''
          setSelected(first)
          setOpenTabs(first ? [first] : [])
          turns = []
          say(message, true)
        }
      }
      draftReady = true
      await build()
    })().catch(() => {
      draftReady = true
    })

    const onMessage = (e: MessageEvent) => {
      const data = e.data as {
        source?: string
        level?: string
        text?: string
      } | null
      if (e.source !== frame?.contentWindow || data?.source !== 'dev-preview')
        return
      if (data.level === 'key') {
        if (data.text === 'Escape') exitFullscreen()
        return
      }
      const entry = { level: data.level ?? 'log', text: data.text ?? '' }
      setConsoleEntries((c) => [...c, entry].slice(-200))
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') exitFullscreen()
    }
    const onFsChange = () => {
      if (!document.fullscreenElement) setFullscreen(false)
    }
    const onHide = () => writeDraft()
    document.addEventListener('fullscreenchange', onFsChange)
    addEventListener('message', onMessage)
    addEventListener('keydown', onKey)
    addEventListener('pagehide', onHide)
    return () => {
      writeDraft()
      removeEventListener('message', onMessage)
      removeEventListener('keydown', onKey)
      removeEventListener('pagehide', onHide)
      document.removeEventListener('fullscreenchange', onFsChange)
      abort?.abort()
      clearTimeout(editTimer)
      clearTimeout(noticeTimer)
      clearInterval(tick)
    }
  })

  const editFile = (content: string) => {
    if (!(selected() in current)) return
    commit({ ...current, [selected()]: content })
    clearTimeout(editTimer)
    editTimer = setTimeout(() => void build().catch(() => {}), 500)
  }

  const createFile = (name: string) => {
    const check = checkFileName(name, current)
    if (!check.ok) return check.error
    commit({ ...current, [check.path]: '' })
    open(check.path)
    say(`Added ${check.path}.`)
    queueMicrotask(() => editor?.focus())
    return undefined
  }

  const renameFile = (path: string, name: string) => {
    const check = checkFileName(name, current, path)
    if (!check.ok) return check.error
    if (check.path === path) return undefined
    const { [path]: content, ...rest } = current
    commit({ ...rest, [check.path]: content })
    setOpenTabs((t) => t.map((p) => (p === path ? check.path : p)))
    if (selected() === path) setSelected(check.path)
    say(`Renamed ${path} to ${check.path}.`)
    void build()
    return undefined
  }

  const deleteFile = (path: string) => {
    if (busy) return
    // No confirmation: the snapshot below makes this one Undo away.
    snapshot(`Before deleting ${path}`)
    const { [path]: _removed, ...rest } = current
    commit(rest)
    syncSelection()
    say(`Deleted ${path}. Undo brings it back.`)
    void build()
  }

  const closeTab = (path: string) => {
    const tabs = openTabs()
    const next = tabs.filter((p) => p !== path)
    setOpenTabs(next)
    if (selected() === path) {
      const i = tabs.indexOf(path)
      setSelected(next[Math.min(i, next.length - 1)] ?? '')
    }
    queueDraft()
  }

  const loadTemplate = (id: string) => {
    if (busy) return
    const next = getTemplateFiles(id)
    if (!next) return
    const name = DEV_TEMPLATES.find((t) => t.id === id)?.name ?? id
    replaceFiles(next, `Before template: ${name}`)
    turns = []
    say(
      `Loaded the ${name} template. Your previous files are in History — Undo brings them back.`,
      true,
    )
  }

  /** The in-page question being asked (save name, or delete a saved one). */
  type Ask = { kind: 'save' } | { kind: 'delete-saved'; name: string }
  const [ask, setAsk] = createSignal<Ask | null>(null)
  const [saveName, setSaveName] = createSignal('')
  let askDialog: HTMLDialogElement | undefined
  let saveNameInput: HTMLInputElement | undefined
  const openAsk = (next: Ask) => {
    setAsk(next)
    if (!askDialog?.open) askDialog?.showModal()
    requestAnimationFrame(() => {
      saveNameInput?.focus()
      saveNameInput?.select()
    })
  }
  const willReplace = () => saved().includes(saveName().trim())

  const saveCurrent = () => {
    setSaveName(saved().at(0) ?? '')
    openAsk({ kind: 'save' })
  }

  const confirmAsk = () => {
    const a = ask()
    if (!a) return
    if (a.kind === 'save') {
      const name = saveName().trim()
      if (!name) return
      try {
        setSaved(Object.keys(saveWorkspace(name, current)).sort())
        say(
          `Saved as "${name}" in this browser. Load it from "Load workspace".`,
        )
      } catch {
        setError(
          'Could not save: this browser is out of storage space. Delete a saved workspace, or use Share to keep a link.',
        )
      }
    } else {
      try {
        setSaved(Object.keys(deleteWorkspace(a.name)).sort())
        say(`Deleted the saved workspace "${a.name}".`)
      } catch {
        setError('Could not delete the saved workspace.')
      }
    }
    askDialog?.close()
  }

  const loadSaved = (name: string) => {
    if (busy) return
    const all = loadWorkspaces()
    if (!(name in all)) return
    replaceFiles(all[name], `Before load: ${name}`)
    turns = []
    say(
      `Loaded "${name}". Your previous files are in History — Undo brings them back.`,
      true,
    )
  }

  const deleteSaved = (name: string) => openAsk({ kind: 'delete-saved', name })

  const restoreSnapshot = (snap: Snapshot) => {
    if (busy) return
    replaceFiles({ ...snap.files }, `Before restore: ${snap.label}`)
    say(`Restored the files from "${snap.label}". Undo goes back.`)
  }

  const undo = () => {
    if (busy) return
    const { stack, snapshot: snap } = popSnapshot(history())
    if (!snap) return
    setHistory(stack)
    commit({ ...snap.files })
    syncSelection()
    setReply('')
    say(`Undone — files are back to "${snap.label}".`)
    void build()
  }

  const stop = () => {
    if (!busy) return
    setStatus('Stopping…')
    abort?.abort()
  }

  const reload = async () => {
    await build()
    if (frame) frame.srcdoc = previewHtml()
  }

  const openInNewTab = () => {
    if (!previewHtml()) return
    // The wrapper keeps the project sandboxed, away from this app's storage.
    const url = URL.createObjectURL(
      new Blob([previewTabDocument(previewHtml())], { type: 'text/html' }),
    )
    if (!window.open(url, '_blank'))
      say('The browser blocked the new tab. Allow pop-ups for this page.')
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }

  const applySplit = (v: number) => {
    currentSplit = Math.min(80, Math.max(20, v))
    setSplit(currentSplit)
  }

  const storeSplit = () => {
    try {
      localStorage.setItem(SPLIT_KEY, String(Math.round(currentSplit)))
    } catch {
      /* storage blocked */
    }
  }

  const onDrag = (e: PointerEvent) => {
    if (
      !layout ||
      !(e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId)
    )
      return
    const rect = layout.getBoundingClientRect()
    applySplit(((e.clientX - rect.left) / rect.width) * 100)
  }

  const onDividerKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowLeft') applySplit(currentSplit - 2)
    else if (e.key === 'ArrowRight') applySplit(currentSplit + 2)
    else if (e.key === 'Home') applySplit(20)
    else if (e.key === 'End') applySplit(80)
    else return
    e.preventDefault()
    storeSplit()
  }

  const focusFullscreenToggle = () =>
    queueMicrotask(() =>
      pane
        ?.querySelector<HTMLButtonElement>('[data-fullscreen-toggle]')
        ?.focus(),
    )

  const toggleFullscreen = () => {
    if (fullscreen()) {
      exitFullscreen()
    } else {
      setFullscreen(true)
      void maybe(pane?.requestFullscreen)
        ?.call(pane)
        .catch(() => {})
    }
    focusFullscreenToggle()
  }

  const share = async () => {
    setShareLink('')
    setError('')
    let hash: string
    try {
      hash = await encodeWorkspace(current)
    } catch {
      setError('Could not make a share link in this browser.')
      return
    }
    if (isShareHashTooLong(hash)) {
      setError(
        'This project is too big to share as a link. Remove large files and try again.',
      )
      return
    }
    const url = `${location.origin}${location.pathname}${hash}`
    const long =
      url.length > LONG_SHARE_LINK_CHARS
        ? ' It is a long link, so some chat and mail apps may cut it off.'
        : ''
    try {
      await navigator.clipboard.writeText(url)
      say(
        `Share link copied. Anyone who opens it gets their own copy of these files.${long}`,
      )
    } catch {
      setShareLink(url)
      say(`Could not copy automatically — copy the link below.${long}`, true)
    }
  }

  /** `model` runs with that model now (a just-picked one is not read back yet). */
  const send = async (model?: ModelSelection) => {
    if (busy) return
    const input = (promptBox?.value ?? prompt()).trim()
    if (!input) return
    const sel = model ?? modelSel()
    const provider = getProvider(sel.providerId).name
    const apiKey = loadStoredApiKey(sel.providerId).key.trim()
    if (!apiKey) {
      setError(
        `Add your ${provider} API key on the Chat page first, then send again.`,
      )
      return
    }
    busy = true
    setRouterRetry(null)
    abort?.abort()
    const controller = new AbortController()
    abort = controller
    // Aborted by Stop (through `controller`) or by the quiet watchdog.
    const streamCtl = new AbortController()
    controller.signal.addEventListener('abort', () => streamCtl.abort())
    let heard = Date.now()
    let quiet = false
    const before = { ...current }
    const snapId = snapshot(
      `Before: ${input.length > 60 ? `${input.slice(0, 60)}…` : input}`,
    )
    const acts: string[] = []
    let text = ''
    let failure = ''
    // Files written since the agent last built: the preview is stale until we rebuild.
    let unbuilt = false
    const note = (a: string) => {
      acts.push(a)
      setActivity([...acts])
    }
    setActivity([])
    setRunning(true)
    setStatus('Thinking…')
    setElapsed(0)
    setError('')
    say('')
    setReply('')
    setPrompt('')
    const started = Date.now()
    clearInterval(tick)
    tick = setInterval(() => {
      setElapsed(Math.round((Date.now() - started) / 1000))
      if (!quiet && Date.now() - heard > DEV_QUIET_MS) {
        quiet = true
        streamCtl.abort()
      }
    }, 1000)
    try {
      const tools = createWorkspaceTools({
        files: () => current,
        write: (path, content) => {
          commit({ ...current, [path]: content })
          unbuilt = true
          note(`wrote ${path}`)
        },
        remove: (path) => {
          const { [path]: _removed, ...rest } = current
          commit(rest)
          syncSelection()
          unbuilt = true
          note(`deleted ${path}`)
        },
        build: async () => {
          unbuilt = false
          note('built')
          return build()
        },
      })
      // Free models sometimes answer with nothing at all: ask once more
      // before telling the user to rephrase.
      let responded = false
      // A busy model can cut a run off after some files are written. Wait,
      // then ask it to finish from the files as they are now.
      let resumes = 0
      let ranTool = false
      let ask = input
      for (let attempt = 0; attempt < 2;) {
        if (attempt > 0) setStatus('No answer, asking again…')
        try {
          for await (const ev of streamModel({
            target: sel,
            messages: buildAgentMessages(turns, ask),
            systemPrompt: `${DEV_SYSTEM_PROMPT} ${workspaceContext(current)}`,
            tools,
            signal: streamCtl.signal,
            restartable: true,
            // Queued or rate limited: say so instead of a bare "Thinking…".
            onNote: (wait) => {
              heard = Date.now()
              if (wait) setStatus(wait)
              else if (attempt === 0 || responded) setStatus('Thinking…')
            },
          })) {
            heard = Date.now()
            if (streamCtl.signal.aborted) break
            if (ev.type === 'tool' || (ev.type === 'text' && ev.delta.trim()))
              responded = true
            if (ev.type === 'tool') ranTool = true
            if (ev.type === 'restart') {
              text = ''
              setReply('')
              setStatus('Thinking…')
            } else if (ev.type === 'text') {
              text += ev.delta
              setReply(text)
              setStatus('Replying…')
            } else if (ev.type === 'tool') {
              setStatus(
                ev.phase === 'start' ? toolStartLabel(ev.name) : 'Thinking…',
              )
            }
          }
          if (quiet) throw new Error(DEV_QUIET_MESSAGE)
        } catch (e) {
          if (quiet) throw new Error(DEV_QUIET_MESSAGE)
          const wait = DEV_RESUME_WAITS_MS.at(resumes)
          if (
            controller.signal.aborted ||
            !ranTool ||
            wait === undefined ||
            modelErrorInfo(e, sel.providerId).kind !== 'busy'
          )
            throw e
          resumes++
          const signal = controller.signal
          for (let left = wait; left > 0 && !signal.aborted; left -= 1000) {
            heard = Date.now()
            setStatus(`Model busy, continuing in ${Math.ceil(left / 1000)}s…`)
            await new Promise((r) => setTimeout(r, Math.min(1000, left)))
          }
          if (signal.aborted) break
          text = ''
          setReply('')
          setStatus('Thinking…')
          ask = `${input}\n\n(Your earlier attempt at this was cut off part-way. Some files may already be changed: read them first, then finish the task.)`
          continue
        }
        if (controller.signal.aborted || responded) break
        attempt++
      }
    } catch (e) {
      if (!controller.signal.aborted) {
        failure = quiet
          ? DEV_QUIET_MESSAGE
          : describeAgentError(e, provider) || 'The agent failed.'
        const target = routerFallbackFor(e, sel)
        if (target) setRouterRetry({ input, target })
      }
    }
    clearInterval(tick)
    const stopped = controller.signal.aborted
    if (unbuilt) {
      setStatus('Building…')
      await build().catch(() => undefined)
    }
    const changed = !sameFiles(before, current)
    // A run that changed nothing leaves no history entry to undo.
    if (!changed) setHistory((h) => h.filter((s) => s.id !== snapId))
    const kept = changed
      ? ' The files it already changed are kept — Undo reverts them.'
      : ''
    if (failure) {
      setError(failure + kept)
    } else if (stopped) {
      say(`Stopped.${kept || ' No files were changed.'}`, true)
    } else {
      const summary = summarizeActivity(acts)
      turns = [
        ...turns,
        { role: 'user', content: input },
        { role: 'assistant', content: text.trim() || `Done: ${summary}.` },
      ]
      const failedBuild = buildErrors().length > 0
      say(
        changed
          ? `Done — ${summary}.${failedBuild ? ' The build failed: see Build errors.' : ''} Undo reverts it.`
          : text.trim()
            ? 'Done — no files changed.'
            : 'The agent finished without changing any files or replying. Try rephrasing, or pick another model.',
        true,
      )
    }
    // Give the request back if it did not go through and nothing new was typed.
    if ((failure || stopped) && !(promptBox?.value ?? '').trim())
      setPrompt(input)
    setStatus('')
    setRunning(false)
    busy = false
    queueDraft()
  }

  const onPromptKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      void send()
    }
  }

  const onEditorKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      leaveEditor = true
      return
    }
    if (
      e.key === 'Tab' &&
      !leaveEditor &&
      !e.shiftKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.metaKey
    ) {
      e.preventDefault()
      const el = e.currentTarget as HTMLTextAreaElement
      // execCommand keeps the browser's own undo stack intact.
      if (!document.execCommand('insertText', false, '  ')) {
        el.setRangeText('  ', el.selectionStart, el.selectionEnd, 'end')
        editFile(el.value)
      }
      return
    }
    if (e.key !== 'Shift') leaveEditor = false
  }

  const showErrors = () => {
    setPanelTab('errors')
    bottomPanel?.scrollIntoView({ block: 'nearest' })
  }

  const modified = () => modifiedPaths(baseline(), files())
  const hasFile = () => selected() in files()

  return (
    <main
      ref={layout}
      class="mx-auto grid max-w-[120rem] gap-4 px-4 py-6 lg:grid-cols-[minmax(0,var(--split))_auto_minmax(0,var(--rest))] lg:gap-2"
      style={{ '--split': `${split()}fr`, '--rest': `${100 - split()}fr` }}
    >
      <section class="min-w-0 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <h1 class="text-foreground text-2xl font-bold tracking-tight">
            Dev workspace
          </h1>
          <div class="flex max-w-full min-w-0 flex-wrap items-center gap-2">
            <ModelSelect value={modelSel} onChange={setModelSel} />
            <Show when={mounted()}>
              <DevTemplateMenu
                saved={saved()}
                onTemplate={loadTemplate}
                onSave={saveCurrent}
                onLoad={loadSaved}
                onDeleteSaved={deleteSaved}
              />
            </Show>
            <button
              type="button"
              class={btn}
              title="Copy a link that opens a copy of these files"
              onClick={() => void share()}
            >
              Share
            </button>
          </div>
        </div>

        <Show when={mounted() && !hasKey()}>
          <ApiKeyNotice action="build with the coding agent" />
        </Show>

        <Show when={error()}>
          <p
            class="text-destructive text-sm [overflow-wrap:anywhere]"
            role="alert"
          >
            {error()}
          </p>
          <Show when={routerRetry()}>
            {(retry) => (
              <div>
                <button
                  type="button"
                  class={btn}
                  data-testid="dev-try-router"
                  disabled={running()}
                  onClick={() => {
                    const { input, target } = retry()
                    setModelSel(target)
                    storeToolModelSelection(target)
                    setPrompt(input)
                    if (promptBox) promptBox.value = input
                    void send(target)
                  }}
                >
                  Try Free Models Router
                </button>
              </div>
            )}
          </Show>
        </Show>

        <div class="flex gap-2">
          <div class="min-w-0 flex-1">
            <textarea
              ref={promptBox}
              class="border-border bg-card text-foreground block min-h-20 w-full rounded-xl border p-3 text-sm"
              aria-label="What should the agent build or change?"
              aria-describedby="dev-prompt-hint"
              placeholder="Describe what to build…"
              value={prompt()}
              onInput={(e) => {
                setPrompt(e.currentTarget.value)
                queueDraft()
              }}
              onKeyDown={onPromptKey}
            />
            <p id="dev-prompt-hint" class="text-muted-foreground mt-1 text-xs">
              The agent edits the files below and rebuilds the preview.
              Ctrl+Enter sends.
            </p>
          </div>
          <div class="flex flex-col gap-1.5 self-start">
            <Show
              when={running()}
              fallback={
                <button
                  type="button"
                  class="bg-primary text-primary-foreground rounded-lg px-3 py-1.5 text-sm font-medium disabled:opacity-50"
                  disabled={!prompt().trim() || !hasKey()}
                  title={
                    !hasKey()
                      ? 'Add an API key first'
                      : !prompt().trim()
                        ? 'Type what to build first'
                        : undefined
                  }
                  onClick={() => void send()}
                >
                  Send
                </button>
              }
            >
              <button type="button" class={btn} onClick={stop}>
                Stop
              </button>
            </Show>
            <button
              type="button"
              class={btn}
              disabled={running() || history().length === 0}
              title={
                running()
                  ? 'Wait for the agent to finish'
                  : history().length === 0
                    ? 'Nothing to undo yet'
                    : 'Go back to the files before the last change'
              }
              onClick={undo}
            >
              Undo
            </button>
          </div>
        </div>

        <div role="status" aria-live="polite" class="text-sm">
          <Show
            when={running()}
            fallback={
              <Show when={notice()}>
                <p class="text-foreground [overflow-wrap:anywhere]">
                  {notice()}
                </p>
              </Show>
            }
          >
            <p class="text-foreground flex flex-wrap items-center gap-x-2">
              <span
                class="bg-primary inline-block size-2 animate-pulse rounded-full"
                aria-hidden="true"
              />
              <span data-testid="dev-status">{status()}</span>
              <span class="text-muted-foreground text-xs" aria-hidden="true">
                {elapsed()}s
              </span>
            </p>
          </Show>
        </div>
        <Show when={running() && activity().length > 0}>
          <ul
            class="text-muted-foreground flex flex-wrap gap-x-3 text-xs [overflow-wrap:anywhere]"
            aria-label="What the agent has done so far"
          >
            <For each={activity().slice(-6)}>{(a) => <li>{a}</li>}</For>
          </ul>
        </Show>
        <Show when={reply()}>
          <div
            class="border-border bg-card text-foreground max-h-48 overflow-auto rounded-xl border p-3 text-sm [overflow-wrap:anywhere] whitespace-pre-wrap"
            role="group"
            aria-label="Agent reply"
            tabindex={0}
          >
            {reply()}
          </div>
        </Show>
        <Show when={shareLink()}>
          <div class="flex gap-2">
            <input
              class="border-border bg-card text-foreground min-w-0 flex-1 rounded-lg border px-2 py-1.5 font-mono text-xs"
              aria-label="Share link"
              readonly
              value={shareLink()}
              onFocus={(e) => e.currentTarget.select()}
              ref={(el) => queueMicrotask(() => el.focus())}
            />
            <button type="button" class={btn} onClick={() => setShareLink('')}>
              Close
            </button>
          </div>
        </Show>

        <div class="border-border grid min-h-64 grid-cols-[8rem_1fr] overflow-hidden rounded-xl border sm:grid-cols-[10rem_1fr]">
          <Show when={mounted()} fallback={<div />}>
            <DevFileTree
              paths={Object.keys(files()).sort()}
              selected={selected()}
              modified={modified()}
              onSelect={open}
              onCreate={createFile}
              onRename={renameFile}
              onDelete={deleteFile}
            />
          </Show>
          <div class="flex min-w-0 flex-col">
            <Show when={mounted()}>
              <DevTabs
                tabs={openTabs()}
                selected={selected()}
                modified={modified()}
                onSelect={(p) => {
                  setSelected(p)
                  queueDraft()
                }}
                onClose={closeTab}
              />
            </Show>
            <textarea
              ref={editor}
              class="bg-card text-foreground min-h-64 w-full flex-1 resize-y p-3 font-mono text-xs"
              spellcheck={false}
              aria-label={
                hasFile() ? `Editor: ${selected()}` : 'Editor (no file open)'
              }
              aria-describedby="dev-editor-hint"
              placeholder={
                hasFile()
                  ? 'This file is empty.'
                  : 'Pick a file on the left, or add one.'
              }
              disabled={!hasFile()}
              value={files()[selected()] ?? ''}
              onInput={(e) => editFile(e.currentTarget.value)}
              onKeyDown={onEditorKey}
              onBlur={() => (leaveEditor = false)}
            />
          </div>
        </div>
        <p id="dev-editor-hint" class="text-muted-foreground text-xs">
          Edits rebuild the preview and are kept in this browser. Tab indents;
          press Esc, then Tab, to leave the editor.
        </p>

        <div ref={bottomPanel}>
          <DevBottomPanel
            tab={panelTab()}
            onTab={setPanelTab}
            consoleEntries={consoleEntries()}
            buildErrors={buildErrors()}
            history={history()}
            busy={running()}
            onRestore={restoreSnapshot}
            onClearConsole={() => setConsoleEntries([])}
          />
        </div>
      </section>

      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize panels"
        aria-valuenow={Math.round(split())}
        aria-valuemin={20}
        aria-valuemax={80}
        title="Drag, or use the arrow keys, to resize. Double-click to reset."
        tabindex={0}
        class="bg-border hover:bg-primary focus-visible:bg-primary hidden w-1.5 cursor-col-resize touch-none self-stretch rounded-full lg:block"
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={onDrag}
        onPointerUp={storeSplit}
        onDblClick={() => {
          applySplit(50)
          storeSplit()
        }}
        onKeyDown={onDividerKey}
      />

      <section class="min-w-0" aria-label="Preview">
        <Errored
          fallback={(err, reset) => (
            <ChatErrorFallback
              error={err()}
              reset={reset}
              label="The preview crashed."
            />
          )}
        >
          <div
            ref={pane}
            class={[
              'border-border bg-card relative flex flex-col overflow-hidden border',
              fullscreen()
                ? 'fixed inset-0 z-[100] h-screen w-screen rounded-none'
                : 'h-[70vh] rounded-xl',
            ]}
          >
            <DevPreviewToolbar
              width={previewWidth()}
              fullscreen={fullscreen()}
              ready={!!previewHtml()}
              onReload={() => void reload()}
              onWidth={setPreviewWidth}
              onOpenTab={openInNewTab}
              onToggleFullscreen={toggleFullscreen}
            />
            <Show when={buildErrors().length > 0}>
              <div
                class="border-border bg-destructive/10 text-foreground flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-2 text-xs"
                data-testid="dev-build-banner"
              >
                <span class="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <strong>Build failed.</strong>{' '}
                  {previewHtml()
                    ? 'The preview shows the last version that worked.'
                    : 'There is nothing to preview yet.'}{' '}
                  {buildErrors()[0]}
                </span>
                <Show when={!fullscreen()}>
                  <button
                    type="button"
                    class="border-border rounded border px-2 py-1"
                    onClick={showErrors}
                  >
                    Show errors
                  </button>
                </Show>
              </div>
            </Show>
            <div class="relative min-h-0 flex-1 overflow-auto">
              <iframe
                ref={frame}
                title="Preview"
                sandbox="allow-scripts"
                srcdoc={previewHtml()}
                class="mx-auto block h-full bg-white"
                style={{
                  width:
                    previewWidth() === 'full' ? '100%' : `${previewWidth()}px`,
                }}
              />
              <Show when={!previewHtml() && buildErrors().length === 0}>
                <p class="text-muted-foreground bg-card absolute inset-0 flex items-center justify-center text-sm">
                  Building the preview…
                </p>
              </Show>
            </div>
          </div>
        </Errored>
      </section>
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events -- backdrop click; Escape closes natively */}
      <dialog
        ref={(el) => (askDialog = el)}
        aria-labelledby="dev-ask-title"
        class="border-border bg-card text-foreground m-auto w-[min(26rem,92vw)] rounded-xl border p-4 backdrop:bg-black/60"
        onClose={() => {
          // The close event is late: the dialog may already be open again.
          if (!askDialog?.open) setAsk(null)
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) askDialog?.close()
        }}
      >
        <Show when={ask()}>
          {(a) => (
            <form
              class="flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault()
                confirmAsk()
              }}
            >
              <h2 id="dev-ask-title" class="text-base font-semibold">
                {a().kind === 'save'
                  ? 'Save workspace'
                  : 'Delete saved workspace?'}
              </h2>
              <Show
                when={a().kind === 'save'}
                fallback={
                  <p class="text-muted-foreground text-sm">
                    “{(a() as { name: string }).name}” will be removed from this
                    browser. Your open files are not affected.
                  </p>
                }
              >
                <label class="flex flex-col gap-1 text-sm" for="dev-save-name">
                  Name
                  <input
                    id="dev-save-name"
                    ref={(el) => (saveNameInput = el)}
                    type="text"
                    maxlength={60}
                    aria-label="Workspace name"
                    class="border-border bg-background min-h-10 rounded-lg border px-3"
                    value={saveName()}
                    onInput={(e) => setSaveName(e.currentTarget.value)}
                  />
                </label>
                <p class="text-muted-foreground min-h-5 text-xs" role="note">
                  {willReplace()
                    ? 'A saved workspace has this name. Saving replaces it.'
                    : 'Saved in this browser only.'}
                </p>
              </Show>
              <div class="flex justify-end gap-2">
                <button
                  type="button"
                  class="border-border hover:bg-muted min-h-10 rounded-lg border px-4 text-sm"
                  onClick={() => askDialog?.close()}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  class="bg-primary text-primary-foreground min-h-10 rounded-lg px-4 text-sm font-medium disabled:opacity-50"
                  disabled={a().kind === 'save' && !saveName().trim()}
                >
                  {a().kind !== 'save'
                    ? 'Delete'
                    : willReplace()
                      ? 'Replace'
                      : 'Save workspace'}
                </button>
              </div>
            </form>
          )}
        </Show>
      </dialog>
    </main>
  )
}
