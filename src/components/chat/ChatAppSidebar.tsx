import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onSettled,
} from 'solid-js'
import {
  ChevronRight,
  Download,
  FolderInput,
  KeyRound,
  PanelLeft,
  PanelLeftClose,
  Pencil,
  Pin,
  SquarePen,
  Tag,
  Upload,
} from '../icons'
import type { ChatConversation, ChatProject } from '../../store/chat.hooks'
import { NEW_CHAT_TITLE, chatActions } from '../../store/chat.store'
import { formatCost } from '../../lib/usage-cost'
import { formatRelativeTime } from '../../lib/relative-time'
import {
  addTag,
  collectTags,
  filterByTag,
  removeTag,
  toggleTagFilter,
} from '../../lib/chat-tags'
import { groupConversations } from '../../lib/chat-projects'
import { requestScrollToMessage } from '../../lib/scroll-to-message'
import { searchSidebarConversations } from '../../lib/conversation-search'
import type { HistoryConversation } from '../../lib/harness/chat-history'

const [tagEditRequest, setTagEditRequest] = createSignal<string | null>(null)

/** Opens the tag popover on a sidebar row (used by the command palette). */
export function requestTagEditor(conversationId: string) {
  setTagEditRequest(conversationId)
}

type ChatAppSidebarProps = {
  sidebarOpen: () => boolean
  onToggleSidebar: () => void
  conversations: () => ChatConversation[]
  projects: () => ChatProject[]
  onNewProject: () => void
  onEditProject: (id: string) => void
  onNewChatInProject: (id: string) => void
  currentConversationId: () => string | null
  onSelectConversation: (id: string) => void
  onCreateConversation: () => void
  onDeleteConversation: (id: string) => void
  getSearchCorpus: () => HistoryConversation[]
  openRouterApiKeyApplied: () => string
  openRouterApiKeyModalOpen: () => boolean
  onOpenOpenRouterModal: () => void
  skillsPreview: () => string
  attachedSkillNames: () => string[]
  onOpenSkillsLibrary: () => void
  onExportChat: (format: 'md' | 'json') => void
  onExportAll: () => void
  onOpenTrash: () => void
  onPrintChat: () => void
  onImportFile: (file: File) => Promise<string>
}

export function ChatAppSidebar(props: ChatAppSidebarProps) {
  return (
    <>
      <Show when={props.sidebarOpen()}>
        {/* Below `sm` the sidebar is an overlay drawer; tap outside to close. */}
        <button
          type="button"
          class="fixed inset-x-0 top-14 bottom-0 z-30 bg-black/40 sm:hidden"
          aria-label="Hide chat list"
          onClick={props.onToggleSidebar}
        />
      </Show>
      <aside
        id="chat-sidebar"
        class={[
          'border-border flex shrink-0 flex-col transition-[width] duration-200 ease-out sm:border-r',
          {
            'bg-background fixed top-14 bottom-0 left-0 z-40 w-[85vw] max-w-xs overflow-hidden border-r pb-[env(safe-area-inset-bottom)] shadow-xl sm:static sm:z-auto sm:h-full sm:w-64 sm:max-w-none sm:pb-0 sm:shadow-none md:w-72':
              props.sidebarOpen(),
            'hidden sm:flex sm:h-full sm:w-12 sm:min-w-12':
              !props.sidebarOpen(),
          },
        ]}
      >
        <Show
          when={props.sidebarOpen()}
          fallback={<CollapsedSidebarActions props={props} />}
        >
          <ExpandedSidebar props={props} />
        </Show>
      </aside>
    </>
  )
}

function CollapsedSidebarActions(props: { props: ChatAppSidebarProps }) {
  return (
    <div class="flex flex-1 flex-col items-center gap-2 py-2">
      <button
        type="button"
        class="text-muted-foreground hover:bg-muted hover:text-foreground rounded-lg p-2"
        onClick={props.props.onToggleSidebar}
        title="Show chat list"
        aria-label="Show chat list"
        aria-expanded="false"
        aria-controls="chat-sidebar"
      >
        <PanelLeft class="size-5 shrink-0" aria-hidden="true" />
      </button>
      <button
        type="button"
        class={[
          'text-muted-foreground hover:bg-muted hover:text-foreground relative rounded-lg p-2',
          {
            'ring-primary/50 ring-2 ring-offset-2 ring-offset-background':
              props.props.openRouterApiKeyApplied().trim().length > 0,
          },
        ]}
        onClick={props.props.onOpenOpenRouterModal}
        title="OpenRouter API key"
        aria-label="OpenRouter API key"
        aria-haspopup="dialog"
        aria-expanded={
          props.props.openRouterApiKeyModalOpen() ? 'true' : 'false'
        }
      >
        <KeyRound class="size-5 shrink-0" aria-hidden="true" />
      </button>
    </div>
  )
}

function ExpandedSidebar(props: { props: ChatAppSidebarProps }) {
  return (
    <>
      <SidebarCollapseBar onToggleSidebar={props.props.onToggleSidebar} />
      <SidebarContent props={props.props} />
    </>
  )
}

function SidebarCollapseBar(props: { onToggleSidebar: () => void }) {
  return (
    <div class="border-border order-1 flex shrink-0 items-center border-b px-3 py-2">
      <button
        type="button"
        class="text-muted-foreground hover:bg-muted hover:text-foreground shrink-0 rounded-lg p-1.5"
        onClick={props.onToggleSidebar}
        title="Hide chat list"
        aria-label="Hide chat list"
        aria-expanded="true"
        aria-controls="chat-sidebar"
      >
        <PanelLeftClose class="size-4 shrink-0" aria-hidden="true" />
      </button>
    </div>
  )
}

function SidebarContent(props: { props: ChatAppSidebarProps }) {
  return (
    <div class="order-2 flex min-h-0 flex-1 flex-col">
      <ConversationPane props={props.props} />
      <SidebarSettings props={props.props} />
    </div>
  )
}

function ConversationPane(props: { props: ChatAppSidebarProps }) {
  return (
    <div class="order-1 flex min-h-0 flex-1 flex-col sm:order-2">
      <ConversationHeader
        onCreateConversation={props.props.onCreateConversation}
        onNewProject={props.props.onNewProject}
      />
      <ConversationSearch props={props.props} />
    </div>
  )
}

function ConversationHeader(props: {
  onCreateConversation: () => void
  onNewProject: () => void
}) {
  return (
    <div class="flex shrink-0 items-center justify-between gap-2 p-3">
      <h2 class="text-muted-foreground min-w-0 flex-1 truncate text-xs font-semibold tracking-wide uppercase">
        Chats
      </h2>
      <button
        type="button"
        class="border-border hover:bg-muted shrink-0 rounded-lg border px-2.5 py-1.5 text-xs font-medium"
        onClick={props.onNewProject}
        title="New project"
        aria-label="New project"
      >
        + Project
      </button>
      <button
        type="button"
        class="bg-primary text-primary-foreground hover:bg-primary/90 shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-medium"
        onClick={props.onCreateConversation}
      >
        New
      </button>
    </div>
  )
}

const SEARCH_DEBOUNCE_MS = 200

function ConversationSearch(props: { props: ChatAppSidebarProps }) {
  const [input, setInput] = createSignal('')
  const [query, setQuery] = createSignal('')
  let timer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(timer))

  function onInput(value: string) {
    setInput(value)
    clearTimeout(timer)
    timer = setTimeout(() => setQuery(value), SEARCH_DEBOUNCE_MS)
  }

  function clear() {
    clearTimeout(timer)
    setInput('')
    setQuery('')
  }

  const [rawTag, setRawTag] = createSignal<string | null>(null)
  const allTags = createMemo(() => collectTags(props.props.conversations()))
  // A tag nobody uses anymore stops filtering.
  const activeTag = createMemo(() => {
    const t = rawTag()
    return t && allTags().some((x) => x.tag === t) ? t : null
  })
  const tagged = createMemo(
    () =>
      new Set(
        filterByTag(props.props.conversations(), activeTag()).map((c) => c.id),
      ),
  )

  const results = createMemo(() => {
    const q = query().trim()
    return q
      ? searchSidebarConversations(props.props.getSearchCorpus(), q).filter(
          (hit) => tagged().has(hit.id),
        )
      : null
  })

  return (
    <>
      <div class="shrink-0 px-3 pb-2">
        <input
          id="sidebar-search-input"
          type="search"
          class="border-border bg-background placeholder:text-muted-foreground w-full rounded-lg border px-2.5 py-1.5 text-sm"
          placeholder="Search chats"
          aria-label="Search chats"
          value={input()}
          onInput={(e) => onInput(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && input()) {
              e.stopPropagation()
              clear()
            }
          }}
        />
      </div>
      <Show when={allTags().length > 0}>
        <div
          class="flex shrink-0 flex-wrap gap-1 px-3 pb-2"
          role="group"
          aria-label="Filter by tag"
        >
          <For each={allTags()}>
            {(entry) => (
              <button
                type="button"
                data-tag-filter={entry.tag}
                aria-pressed={activeTag() === entry.tag ? 'true' : 'false'}
                class={[
                  'max-w-full truncate rounded-full border px-2 py-0.5 text-[11px]',
                  activeTag() === entry.tag
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border text-muted-foreground hover:bg-muted hover:text-foreground',
                ]}
                onClick={() => setRawTag((t) => toggleTagFilter(t, entry.tag))}
              >
                #{entry.tag}
              </button>
            )}
          </For>
        </div>
      </Show>
      <Show
        when={results()}
        fallback={<ConversationNav props={props.props} tag={activeTag()} />}
      >
        {(hits) => (
          <nav
            class="min-h-0 flex-1 overflow-y-auto"
            aria-label="Search results"
          >
            <Show
              when={hits().length > 0}
              fallback={
                <p class="text-muted-foreground px-4 py-2 text-sm">
                  No matching chats.
                </p>
              }
            >
              <ul class="space-y-0.5 px-2 pb-3">
                <For each={hits()}>
                  {(hit) => (
                    <li>
                      <button
                        type="button"
                        class={[
                          'hover:bg-muted w-full rounded-lg px-2 py-2 text-left text-sm',
                          {
                            'bg-muted':
                              props.props.currentConversationId() === hit.id,
                          },
                        ]}
                        onClick={() => {
                          props.props.onSelectConversation(hit.id)
                          if (hit.messageId)
                            requestScrollToMessage(hit.messageId)
                        }}
                      >
                        <span class="block truncate font-medium">
                          {hit.title || NEW_CHAT_TITLE}
                        </span>
                        <Show when={hit.snippet}>
                          {(snippet) => (
                            <span class="text-muted-foreground block text-xs break-words">
                              {snippet().before}
                              <mark class="bg-primary/20 text-foreground rounded-sm">
                                {snippet().match}
                              </mark>
                              {snippet().after}
                            </span>
                          )}
                        </Show>
                      </button>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </nav>
        )}
      </Show>
    </>
  )
}

const COLLAPSED_PROJECTS_KEY = 'sidebar-collapsed-projects'

function loadCollapsedProjects(): Set<string> {
  try {
    const raw: unknown = JSON.parse(
      localStorage.getItem(COLLAPSED_PROJECTS_KEY) ?? '[]',
    )
    return new Set(
      Array.isArray(raw) ? raw.filter((x) => typeof x === 'string') : [],
    )
  } catch {
    return new Set()
  }
}

function ConversationNav(props: {
  props: ChatAppSidebarProps
  tag: string | null
}) {
  const [now, setNow] = createSignal(Date.now())
  onSettled(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(id)
  })
  const [collapsed, setCollapsed] = createSignal<Set<string>>(
    loadCollapsedProjects(),
  )
  const toggleCollapsed = (id: string) => {
    const next = new Set(collapsed())
    if (!next.delete(id)) next.add(id)
    setCollapsed(next)
    try {
      localStorage.setItem(COLLAPSED_PROJECTS_KEY, JSON.stringify([...next]))
    } catch {
      /* ignore */
    }
  }
  const visible = createMemo(() =>
    filterByTag(props.props.conversations(), props.tag),
  )
  const grouped = createMemo(() =>
    groupConversations(visible(), props.props.projects(), props.tag === null),
  )
  const renderItems = (items: () => ChatConversation[]) => (
    <For each={items()} keyed={(c) => c.id}>
      {(conversation) => (
        <ConversationListItem
          conversation={conversation()}
          now={now}
          projects={props.props.projects}
          currentConversationId={props.props.currentConversationId}
          onSelectConversation={props.props.onSelectConversation}
          onDeleteConversation={props.props.onDeleteConversation}
          onNewProject={props.props.onNewProject}
        />
      )}
    </For>
  )
  return (
    <nav
      id="sidebar-conversations-nav"
      class="min-h-0 flex-1 overflow-y-auto"
      aria-label="Conversations"
    >
      <Show when={visible().length === 0}>
        <p
          class="text-muted-foreground px-4 py-6 text-center text-sm"
          role="status"
        >
          {props.tag
            ? 'No chats with this tag'
            : 'No chats yet — start a new one'}
        </p>
      </Show>
      <Show when={grouped().pinned.length > 0}>
        <h3 class="text-muted-foreground px-4 pt-1 pb-1 text-xs font-medium">
          Pinned
        </h3>
        <ul class="space-y-0.5 px-2 pb-2">
          {renderItems(() => grouped().pinned)}
        </ul>
      </Show>
      <For each={grouped().groups} keyed={(g) => g.project.id}>
        {(group) => (
          <section
            data-testid="project-group"
            aria-label={`Project: ${group().project.name}`}
          >
            <div class="flex items-center gap-0.5 px-2 pt-1">
              <button
                type="button"
                class="hover:bg-muted flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs font-medium"
                aria-expanded={
                  collapsed().has(group().project.id) ? 'false' : 'true'
                }
                data-testid="project-header"
                onClick={() => toggleCollapsed(group().project.id)}
              >
                <ChevronRight
                  class={[
                    'text-muted-foreground size-3.5 shrink-0 transition-transform',
                    { 'rotate-90': !collapsed().has(group().project.id) },
                  ]}
                  aria-hidden="true"
                />
                <span aria-hidden="true">{group().project.emoji}</span>
                <span class="min-w-0 flex-1 truncate">
                  {group().project.name}
                </span>
                <span class="text-muted-foreground shrink-0 font-normal">
                  {group().chats.length}
                </span>
              </button>
              <button
                type="button"
                class="text-muted-foreground hover:text-foreground hover:bg-muted shrink-0 rounded-lg px-2 py-1.5"
                title="New chat in project"
                aria-label={`New chat in project: ${group().project.name}`}
                onClick={() =>
                  props.props.onNewChatInProject(group().project.id)
                }
              >
                <span class="text-sm leading-none" aria-hidden="true">
                  +
                </span>
              </button>
              <button
                type="button"
                class="text-muted-foreground hover:text-foreground hover:bg-muted shrink-0 rounded-lg px-2 py-1.5"
                title="Edit project"
                aria-label={`Edit project: ${group().project.name}`}
                onClick={() => props.props.onEditProject(group().project.id)}
              >
                <Pencil class="size-3.5" aria-hidden="true" />
              </button>
            </div>
            <Show when={!collapsed().has(group().project.id)}>
              <ul class="space-y-0.5 px-2 pb-2 pl-4">
                {renderItems(() => group().chats)}
              </ul>
            </Show>
          </section>
        )}
      </For>
      <Show
        when={grouped().groups.length > 0 && grouped().ungrouped.length > 0}
      >
        <h3 class="text-muted-foreground px-4 pt-1 pb-1 text-xs font-medium">
          Chats
        </h3>
      </Show>
      <ul class="space-y-0.5 px-2 pb-3">
        {renderItems(() => grouped().ungrouped)}
      </ul>
    </nav>
  )
}

function ConversationListItem(props: {
  conversation: ChatConversation
  now: () => number
  projects: () => ChatProject[]
  onNewProject: () => void
  currentConversationId: () => string | null
  onSelectConversation: (id: string) => void
  onDeleteConversation: (id: string) => void
}) {
  const [confirmingDelete, setConfirmingDelete] = createSignal(false)
  const [editing, setEditing] = createSignal(false)
  const [draft, setDraft] = createSignal('')
  const [tagsOpen, setTagsOpen] = createSignal(false)
  const [moveOpen, setMoveOpen] = createSignal(false)
  createEffect(
    () => tagEditRequest() === props.conversation.id,
    (hit) => {
      if (!hit) return
      setTagEditRequest(null)
      setTagsOpen(true)
    },
  )
  const startEdit = () => {
    setDraft(props.conversation.title || NEW_CHAT_TITLE)
    setEditing(true)
  }
  const commit = () => {
    if (!editing()) return
    setEditing(false)
    chatActions.renameConversation(props.conversation.id, draft())
  }

  createEffect(confirmingDelete, (armed) => {
    if (!armed) return
    const timer = setTimeout(() => setConfirmingDelete(false), 4000)
    return () => clearTimeout(timer)
  })

  return (
    <li class="flex flex-wrap items-stretch gap-0.5">
      <Show when={editing()}>
        <input
          type="text"
          ref={(el: HTMLInputElement) => queueMicrotask(() => el.select())}
          autofocus
          aria-label="Chat title"
          class="border-border bg-background min-w-0 flex-1 rounded-lg border px-2 py-2 text-sm"
          value={draft()}
          onInput={(e) => setDraft(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit()
            else if (e.key === 'Escape') setEditing(false)
          }}
          onBlur={commit}
        />
      </Show>
      <Show when={!editing()}>
        <button
          type="button"
          class={[
            'hover:bg-muted min-w-0 flex-1 rounded-lg px-2 py-2.5 text-left text-sm sm:py-2',
            {
              'bg-muted font-medium':
                props.currentConversationId() === props.conversation.id,
            },
          ]}
          onClick={() => {
            setConfirmingDelete(false)
            props.onSelectConversation(props.conversation.id)
          }}
          onDblClick={startEdit}
        >
          <span class="block truncate">
            {props.conversation.title || NEW_CHAT_TITLE}
          </span>
          <span
            class="text-muted-foreground mt-0.5 block text-[11px] tabular-nums"
            title={new Date(props.conversation.updatedAt).toLocaleString()}
          >
            {formatRelativeTime(props.conversation.updatedAt, props.now())}
            <Show when={(props.conversation.sessionTotalCost ?? 0) > 0}>
              {' · '}
              {formatCost(props.conversation.sessionTotalCost ?? 0)}
            </Show>
          </span>
          <Show when={(props.conversation.tags?.length ?? 0) > 0}>
            <span class="mt-0.5 flex flex-wrap gap-1" data-testid="row-tags">
              <For each={props.conversation.tags}>
                {(t) => (
                  <span class="bg-muted text-muted-foreground max-w-full truncate rounded-full px-1.5 text-[10px] font-normal">
                    #{t}
                  </span>
                )}
              </For>
            </span>
          </Show>
        </button>
      </Show>
      <button
        type="button"
        title={props.conversation.pinned ? 'Unpin chat' : 'Pin chat'}
        aria-label={`${props.conversation.pinned ? 'Unpin' : 'Pin'} chat: ${props.conversation.title || NEW_CHAT_TITLE}`}
        aria-pressed={props.conversation.pinned ? 'true' : 'false'}
        class={[
          'hover:bg-muted shrink-0 rounded-lg px-2',
          props.conversation.pinned
            ? 'text-primary'
            : 'text-muted-foreground hover:text-foreground',
        ]}
        onClick={() => chatActions.togglePinned(props.conversation.id)}
      >
        <Pin class="size-3.5" aria-hidden="true" />
      </button>
      <button
        type="button"
        title="Rename chat"
        aria-label={`Rename chat: ${props.conversation.title || NEW_CHAT_TITLE}`}
        class="text-muted-foreground hover:text-foreground hover:bg-muted shrink-0 rounded-lg px-2"
        onClick={startEdit}
      >
        <Pencil class="size-3.5" aria-hidden="true" />
      </button>
      <button
        type="button"
        title="Edit tags"
        aria-label={`Edit tags: ${props.conversation.title || NEW_CHAT_TITLE}`}
        aria-expanded={tagsOpen() ? 'true' : 'false'}
        class={[
          'hover:bg-muted shrink-0 rounded-lg px-2',
          (props.conversation.tags?.length ?? 0) > 0
            ? 'text-primary'
            : 'text-muted-foreground hover:text-foreground',
        ]}
        onClick={() => setTagsOpen((o) => !o)}
      >
        <Tag class="size-3.5" aria-hidden="true" />
      </button>
      <button
        type="button"
        title="Move to project…"
        aria-label={`Move to project: ${props.conversation.title || NEW_CHAT_TITLE}`}
        aria-expanded={moveOpen() ? 'true' : 'false'}
        class={[
          'hover:bg-muted shrink-0 rounded-lg px-2',
          props.conversation.projectId
            ? 'text-primary'
            : 'text-muted-foreground hover:text-foreground',
        ]}
        onClick={() => setMoveOpen((o) => !o)}
      >
        <FolderInput class="size-3.5" aria-hidden="true" />
      </button>
      <Show
        when={confirmingDelete()}
        fallback={
          <button
            type="button"
            title="Delete chat"
            aria-label={`Delete chat: ${props.conversation.title || NEW_CHAT_TITLE}`}
            class="text-muted-foreground hover:text-destructive hover:bg-muted shrink-0 rounded-lg px-3 text-base sm:px-2 sm:text-sm"
            onClick={() => setConfirmingDelete(true)}
          >
            ×
          </button>
        }
      >
        <button
          type="button"
          ref={(el) => queueMicrotask(() => el.focus())}
          title="Confirm delete"
          aria-label={`Confirm delete: ${props.conversation.title || NEW_CHAT_TITLE}`}
          class="text-destructive hover:bg-muted shrink-0 rounded-lg px-2 text-xs font-medium"
          onClick={() => {
            setConfirmingDelete(false)
            props.onDeleteConversation(props.conversation.id)
          }}
          onBlur={() => setConfirmingDelete(false)}
        >
          Delete?
        </button>
      </Show>
      <Show when={moveOpen()}>
        <div
          role="group"
          aria-label="Move to project"
          class="border-border bg-card basis-full space-y-0.5 rounded-lg border p-1"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation()
              setMoveOpen(false)
            }
          }}
        >
          <For each={props.projects()}>
            {(p) => (
              <button
                type="button"
                class="hover:bg-muted flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs"
                aria-pressed={
                  props.conversation.projectId === p.id ? 'true' : 'false'
                }
                onClick={() => {
                  chatActions.setConversationProject(
                    props.conversation.id,
                    p.id,
                  )
                  setMoveOpen(false)
                }}
              >
                <span aria-hidden="true">{p.emoji}</span>
                <span class="min-w-0 flex-1 truncate">{p.name}</span>
                <Show when={props.conversation.projectId === p.id}>
                  <span aria-hidden="true">✓</span>
                </Show>
              </button>
            )}
          </For>
          <Show when={props.conversation.projectId}>
            <button
              type="button"
              class="hover:bg-muted w-full rounded-md px-2 py-1.5 text-left text-xs"
              onClick={() => {
                chatActions.setConversationProject(props.conversation.id, null)
                setMoveOpen(false)
              }}
            >
              No project
            </button>
          </Show>
          <button
            type="button"
            class="text-muted-foreground hover:bg-muted w-full rounded-md px-2 py-1.5 text-left text-xs"
            onClick={() => {
              setMoveOpen(false)
              props.onNewProject()
            }}
          >
            New project…
          </button>
        </div>
      </Show>
      <Show when={tagsOpen()}>
        <TagEditor
          conversationId={props.conversation.id}
          tags={props.conversation.tags ?? []}
          onClose={() => setTagsOpen(false)}
        />
      </Show>
    </li>
  )
}

function TagEditor(props: {
  conversationId: string
  tags: string[]
  onClose: () => void
}) {
  const [value, setValue] = createSignal('')
  const commit = (v = value()) => {
    if (!v.trim()) return
    chatActions.setConversationTags(props.conversationId, addTag(props.tags, v))
    setValue('')
  }
  return (
    <div
      role="group"
      aria-label="Chat tags"
      class="border-border bg-card basis-full space-y-1.5 rounded-lg border p-2"
    >
      <div class="flex flex-wrap gap-1">
        <For each={props.tags}>
          {(t) => (
            <button
              type="button"
              aria-label={`Remove tag ${t}`}
              class="bg-muted hover:bg-destructive/20 inline-flex max-w-full items-center gap-1 truncate rounded-full px-2 py-0.5 text-[11px]"
              onClick={() =>
                chatActions.setConversationTags(
                  props.conversationId,
                  removeTag(props.tags, t),
                )
              }
            >
              #{t} <span aria-hidden="true">×</span>
            </button>
          )}
        </For>
      </div>
      <input
        type="text"
        ref={(el: HTMLInputElement) => queueMicrotask(() => el.focus())}
        aria-label="Add tag"
        maxlength={20}
        disabled={props.tags.length >= 5}
        placeholder={
          props.tags.length >= 5 ? 'Max 5 tags' : 'Add tag, press Enter'
        }
        class="border-border bg-background placeholder:text-muted-foreground w-full rounded-md border px-2 py-1 text-xs"
        value={value()}
        onInput={(e) => {
          const v = e.currentTarget.value
          if (v.includes(',')) {
            commit(v)
          } else setValue(v)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.isComposing) {
            e.preventDefault()
            commit()
          } else if (e.key === 'Escape') {
            e.stopPropagation()
            props.onClose()
          }
        }}
      />
    </div>
  )
}

function SidebarSettings(props: { props: ChatAppSidebarProps }) {
  return (
    <div class="border-border order-2 shrink-0 space-y-2 border-b px-2 py-2 sm:order-1">
      <ApiKeyButton props={props.props} />
      <ExportImportMenu props={props.props} />
      <Show when={props.props.currentConversationId()}>
        <CurrentConversationSettings props={props.props} />
      </Show>
    </div>
  )
}

function ApiKeyButton(props: { props: ChatAppSidebarProps }) {
  return (
    <button
      type="button"
      class="border-border text-muted-foreground hover:bg-muted hover:text-foreground inline-flex w-full items-center justify-center gap-2 rounded-lg border px-2 py-1.5 text-xs font-medium"
      onClick={props.props.onOpenOpenRouterModal}
      aria-haspopup="dialog"
      aria-expanded={props.props.openRouterApiKeyModalOpen() ? 'true' : 'false'}
    >
      <KeyRound class="size-3.5 shrink-0" aria-hidden="true" />
      <span class="whitespace-nowrap">API key</span>
      <Show when={props.props.openRouterApiKeyApplied().trim().length > 0}>
        <span
          class="bg-primary/15 text-primary rounded px-1.5 py-px text-[10px] font-medium"
          title="A browser-stored key is in use"
        >
          Set
        </span>
      </Show>
    </button>
  )
}

function ExportImportMenu(props: { props: ChatAppSidebarProps }) {
  const [status, setStatus] = createSignal('')
  let fileInput: HTMLInputElement | undefined
  const item =
    'text-foreground hover:bg-muted block w-full rounded px-2 py-1 text-left text-xs'
  return (
    <details class="group/exp border-border bg-card/30 rounded-lg border">
      <summary class="text-muted-foreground hover:bg-muted/40 flex cursor-pointer list-none items-center gap-2 px-2 py-1.5 text-xs font-medium [&::-webkit-details-marker]:hidden">
        <Download class="size-3.5 shrink-0" aria-hidden="true" />
        Export / import
      </summary>
      <div class="border-border space-y-0.5 border-t p-1">
        <Show when={props.props.currentConversationId()}>
          <button
            type="button"
            class={item}
            onClick={() => props.props.onExportChat('md')}
          >
            Export chat (Markdown)
          </button>
          <button
            type="button"
            class={item}
            onClick={() => props.props.onExportChat('json')}
          >
            Export chat (JSON)
          </button>
        </Show>
        <Show when={props.props.currentConversationId()}>
          <button
            type="button"
            class={item}
            onClick={() => props.props.onPrintChat()}
          >
            Print / Save as PDF
          </button>
        </Show>
        <button type="button" class={item} onClick={props.props.onExportAll}>
          Export all chats (JSON)
        </button>
        <button type="button" class={item} onClick={() => fileInput?.click()}>
          <Upload class="mr-1 inline size-3" aria-hidden="true" />
          Import chats…
        </button>
        <button type="button" class={item} onClick={props.props.onOpenTrash}>
          Recently deleted…
        </button>
        <input
          ref={fileInput}
          type="file"
          accept="application/json,.json"
          class="hidden"
          onChange={async (e) => {
            const input = e.currentTarget
            const file = input.files?.[0]
            input.value = ''
            if (!file) return
            setStatus(await props.props.onImportFile(file))
          }}
        />
        <Show when={status()}>
          <p
            class="text-muted-foreground m-0 px-2 py-1 text-[11px]"
            role="status"
          >
            {status()}
          </p>
        </Show>
      </div>
    </details>
  )
}

function CurrentConversationSettings(props: { props: ChatAppSidebarProps }) {
  return (
    <>
      <SkillsPreview props={props.props} />
      <button
        type="button"
        class="bg-secondary text-secondary-foreground hover:bg-secondary/90 inline-flex w-full items-center justify-center gap-2 rounded-lg px-2 py-1.5 text-xs font-medium"
        onClick={props.props.onOpenSkillsLibrary}
        aria-haspopup="dialog"
      >
        <SquarePen class="size-3.5 shrink-0" aria-hidden="true" />
        Manage skills
      </button>
    </>
  )
}

function SkillsPreview(props: { props: ChatAppSidebarProps }) {
  return (
    <details class="group/sys border-border bg-card/30 rounded-lg border">
      <summary class="text-muted-foreground hover:bg-muted/40 flex cursor-pointer list-none items-start gap-2 px-2 py-1.5 text-[11px] leading-snug [&::-webkit-details-marker]:hidden">
        <ChevronRight
          class="text-muted-foreground mt-0.5 size-3.5 shrink-0 transition-transform group-open/sys:rotate-90"
          aria-hidden="true"
        />
        <span class="min-w-0 flex-1">
          <span class="text-foreground font-semibold">Skills</span>
          <span class="text-muted-foreground/80 hidden md:block font-normal">
            (attached to this chat)
          </span>
          <span class="text-muted-foreground mt-0.5 block truncate font-normal">
            {props.props.skillsPreview()}
          </span>
        </span>
      </summary>
      <div
        class="border-border border-t px-2 py-1.5"
        role="region"
        aria-label="Attached skills"
      >
        <Show
          when={props.props.attachedSkillNames().length > 0}
          fallback={
            <p class="text-muted-foreground m-0 text-xs italic">
              Baseline only — no skills attached.
            </p>
          }
        >
          <ul class="m-0 list-disc space-y-0.5 pl-4 text-xs">
            <For each={props.props.attachedSkillNames()}>
              {(name) => <li class="text-foreground">{name}</li>}
            </For>
          </ul>
        </Show>
      </div>
    </details>
  )
}
