// Pure to-do rules, shared by the worker and the UI.
import { parseAssignee, type Assignee } from './bots'

export type Priority = 'high' | 'med' | 'low'
/** `pending`: waits on something outside, such as a deploy, a reply or an account. */
export type Status = 'backlog' | 'ready' | 'doing' | 'pending' | 'review' | 'done'

/** Text, or a picture the hub keeps under this id. */
export type ReviewSide = { text: string } | { image: string }
export type ReviewPair = { title: string; before: ReviewSide | null; after: ReviewSide | null }
/** What the owner looks at before accepting the work; `repro` and `test` are markdown steps. */
export type Review = { by: Assignee | null; at: number; pairs: ReviewPair[]; repro: string; test: string }
export const REVIEW_PAIRS = 30
export const REVIEW_TEXT = 6000
export const SIDE_TEXT = 1500
/** A stored to-do must fit one storage part with its description and notes. */
export const REVIEW_BYTES = 50_000
const COMMENTS_BYTES = 50_000

export const jsonBytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length

export function parseReview(value: unknown): Review | null {
  const rec = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {})
  const side = (v: unknown): ReviewSide | null => {
    const r = rec(v)
    return typeof r.image === 'string' && r.image ? { image: r.image } : typeof r.text === 'string' && r.text ? { text: r.text } : null
  }
  const r = rec(value)
  const pairs = (Array.isArray(r.pairs) ? r.pairs : []).flatMap((v): ReviewPair[] => {
    const p = { title: typeof rec(v).title === 'string' ? (rec(v).title as string) : '', before: side(rec(v).before), after: side(rec(v).after) }
    return p.before || p.after ? [p] : []
  })
  const review = { by: parseAssignee(r.by), at: typeof r.at === 'number' ? r.at : 0, pairs, repro: typeof r.repro === 'string' ? r.repro : '', test: typeof r.test === 'string' ? r.test : '' }
  return pairs.length || review.repro || review.test ? review : null
}

/** How far the work is. `startedAt`: when it went in progress; `left`: minutes the bot expects at `at`; `marks`: earlier reports, oldest first, for the pace. */
export type Progress = { percent: number | null; step: string; left: number | null; at: number; startedAt: number; marks: { at: number; percent: number }[] }
export const PROGRESS_MARKS = 12
export const STEP_MAX = 200

export function parseProgress(value: unknown): Progress | null {
  if (typeof value !== 'object' || value === null) return null
  const r = value as Record<string, unknown>
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  const startedAt = num(r.startedAt)
  if (startedAt === null) return null
  const percent = num(r.percent)
  const marks = (Array.isArray(r.marks) ? r.marks : []).flatMap((m): { at: number; percent: number }[] => {
    const at = num((m as Record<string, unknown>)?.at)
    const pc = num((m as Record<string, unknown>)?.percent)
    return at !== null && pc !== null ? [{ at, percent: pc }] : []
  })
  return {
    percent: percent === null ? null : Math.min(100, Math.max(0, percent)),
    step: typeof r.step === 'string' ? r.step.slice(0, STEP_MAX) : '',
    left: num(r.left),
    at: num(r.at) ?? startedAt,
    startedAt,
    marks: marks.slice(-PROGRESS_MARKS)
  }
}

/** A fresh start: the clock runs from now. */
export const startedProgress = (now: number): Progress => ({ percent: null, step: '', left: null, at: now, startedAt: now, marks: [] })

/** A new report from the bot, kept with the earlier ones for the pace. */
export function reportProgress(old: Progress | null, report: { percent: number | null; step: string; left: number | null }, now: number): Progress {
  const base = old ?? startedProgress(now)
  const marks = report.percent === null ? base.marks : [...base.marks, { at: now, percent: report.percent }].slice(-PROGRESS_MARKS)
  return { ...base, percent: report.percent ?? base.percent, step: report.step || base.step, left: report.left, at: now, marks }
}

/**
 * What a card shows: done share (0..100, or null), minutes in, and minutes left (negative: over time).
 * Left comes from the bot's own guess counted down since it said it; without one, from the pace of its reports.
 */
export function progressNow(p: Progress, now: number, checklist: { done: number; total: number } | null = null): { percent: number | null; spent: number; left: number | null } {
  const percent = p.percent ?? (checklist && checklist.total ? Math.round((100 * checklist.done) / checklist.total) : null)
  const spent = Math.max(0, (now - p.startedAt) / 60_000)
  let left: number | null = null
  if (p.left !== null) left = p.left - (now - p.at) / 60_000
  else if (percent !== null && percent > 0 && percent < 100) {
    const points = [{ at: p.startedAt, percent: 0 }, ...p.marks]
    const from = points.length > 3 ? points[points.length - 4] : points[0]
    const last = points[points.length - 1]
    const rate = last.at > from.at && last.percent > from.percent ? (last.percent - from.percent) / ((last.at - from.at) / 60_000) : percent / Math.max(1, (p.at - p.startedAt) / 60_000)
    left = (100 - percent) / rate - (now - p.at) / 60_000
  }
  if (percent === 100) left = 0
  return { percent, spent, left }
}

export const reviewImages = (todo: Todo): string[] => [
  ...(todo.review?.pairs ?? []).flatMap((p) => [p.before, p.after].flatMap((s) => (s && 'image' in s ? [s.image] : []))),
  ...todo.comments.flatMap((c) => c.images)
]

/** The newest comments that fit. */
export function keepComments(comments: Comment[]): Comment[] {
  let kept = comments.slice(-COMMENTS_MAX)
  while (kept.length > 1 && jsonBytes(kept) > COMMENTS_BYTES) kept = kept.slice(1)
  return kept
}

/** One message under a to-do. `info`: it needs no answer from the owner. */
/** `via`: where the owner said it when a bot copied it from elsewhere, such as "chat" (Orca Mobile or a bot chat). */
export type Comment = { id: string; author: Assignee; text: string; at: number; info: boolean; images: string[]; via?: string }
export const COMMENT_IMAGES = 6
export const COMMENTS_MAX = 100
export const COMMENT_MAX = 4000

export function parseComments(value: unknown): Comment[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((v): Comment[] => {
    const r = typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {}
    const author = parseAssignee(r.author)
    const images = Array.isArray(r.images) ? r.images.filter((i): i is string => typeof i === 'string' && /^[a-z0-9-]{6,40}$/.test(i)).slice(0, COMMENT_IMAGES) : []
    if (typeof r.id !== 'string' || !author || typeof r.text !== 'string' || (!r.text && !images.length)) return []
    const via = typeof r.via === 'string' && /^[a-z]{2,12}$/.test(r.via) ? r.via : null
    return [{ id: r.id, author, text: r.text, at: typeof r.at === 'number' ? r.at : 0, info: r.info === true, images, ...(via ? { via } : {}) }]
  })
}

/** The bot's newest comment the owner has not answered; null when there is none or the to-do is done. */
export function unanswered(todo: Todo): Comment | null {
  if (todo.status === 'done') return null
  for (const c of [...todo.comments].reverse()) {
    if (c.author === 'me') return null
    if (!c.info) return c
  }
  return null
}

export type Todo = {
  id: string
  /** Short address such as `WEB-12`; empty until the worker assigns it. */
  ref: string
  title: string
  status: Status
  priority: Priority | null
  tags: string[]
  /** Markdown; `- [ ]` lines are a checklist. */
  description: string
  notes: string
  links: string[]
  /** Agent sessions working on it, newest first. */
  sessions: Session[]
  /** Matched case-insensitively. */
  project: string | null
  /** Who does it; null is nobody. */
  assignee: Assignee | null
  /** Oldest first. */
  comments: Comment[]
  review: Review | null
  /** Only while in progress. */
  progress: Progress | null
  /** The to-do this one is a sub-issue of; one level deep. */
  parentId: string | null
  /** Sort key within its status. */
  order: number
  createdAt: number
  /** Last user-visible change. */
  updatedAt: number
  doneAt: number | null
}

export type AgentState = 'working' | 'blocked' | 'waiting' | 'done'
export const AGENT_STATES: readonly AgentState[] = ['working', 'blocked', 'waiting', 'done']
export const isAgentState = (v: unknown): v is AgentState => AGENT_STATES.some((s) => s === v)

/** Where an agent works on a to-do. `workspaceId` is a `workspace.list` id. */
export type Session = {
  workspaceId: string
  /** Display name when linked. */
  workspace: string
  branch: string | null
  /** `claude`, `codex`, `omp`, … */
  agent: string | null
  terminalId: string | null
  sessionId: string | null
  state: AgentState | null
  /** Last change. */
  at: number
}

export const SESSIONS_MAX = 10

export const sessionKey = (s: Session): string => s.terminalId ?? s.sessionId ?? s.workspaceId

/** Only the worker writes this key. */
export const STORAGE_KEY = 'todos'

export const STATUSES: readonly Status[] = ['backlog', 'ready', 'doing', 'pending', 'review', 'done']
export const STATUS_NAME: Record<Status, string> = {
  backlog: 'Backlog',
  ready: 'Ready',
  doing: 'In progress',
  pending: 'Pending',
  review: 'In review',
  done: 'Done'
}
export const ACTIVE: readonly Status[] = ['ready', 'doing', 'pending', 'review']

export const TEXT_FIELDS = ['description', 'notes'] as const
export type TextField = (typeof TEXT_FIELDS)[number]
export const TEXT_MAX = 20_000

export type Filter = 'active' | 'backlog' | 'done' | 'all'

export type PriorityFilter = 'any' | Priority | 'none'

const PRIORITY_WORDS: Record<string, Priority> = {
  high: 'high',
  h: 'high',
  med: 'med',
  medium: 'med',
  m: 'med',
  low: 'low',
  l: 'low'
}

export const isPriority = (v: unknown): v is Priority => v === 'high' || v === 'med' || v === 'low'
export const isStatus = (v: unknown): v is Status => STATUSES.some((s) => s === v)
export const isDone = (todo: Todo): boolean => todo.status === 'done'

/** A URL, bare github/gitlab path or `owner/repo#123` as a URL; null if not a link. */
export function normalizeLink(text: string): string | null {
  const word = text.trim().replace(/[.,;:!?)\]]+$/, '')
  const short = /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(word)
  if (short) return `https://github.com/${short[1]}/${short[2]}/issues/${short[3]}`
  const candidate = /^(github\.com|gitlab\.com)\//i.test(word) ? `https://${word}` : word
  if (!/^https?:\/\//i.test(candidate) || candidate.length > LINK_MAX_LENGTH) return null
  try {
    const url = new URL(candidate)
    return url.hostname.includes('.') ? url.href : null
  } catch {
    return null
  }
}

export const LINKS_MAX = 20
const LINK_MAX_LENGTH = 2000

/** Pulls `#tag`, `!priority`, `+project`, `^REF` (parent) and links out of quick-add text. */
export function parseQuickAdd(text: string): {
  title: string
  priority: Priority | null
  tags: string[]
  links: string[]
  project: string | null
  parent: string | null
} {
  const words: string[] = []
  const tags: string[] = []
  const links: string[] = []
  let priority: Priority | null = null
  let project: string | null = null
  let parent: string | null = null
  for (const word of text.trim().split(/\s+/)) {
    const link = normalizeLink(word)
    if (link) {
      if (!links.includes(link) && links.length < LINKS_MAX) links.push(link)
      continue
    }
    const tag = /^#([\p{L}\p{N}_-]+)$/u.exec(word)?.[1]
    if (tag && !/^\d+$/.test(tag)) {
      const lower = tag.toLowerCase()
      if (!tags.includes(lower)) tags.push(lower)
      continue
    }
    const named = /^\+([\p{L}\p{N}_.-]+)$/u.exec(word)?.[1]
    if (named && named.length <= PROJECT_MAX) {
      project = named
      continue
    }
    const ref = /^\^([A-Za-z0-9]{1,4}-[1-9]\d*)$/.exec(word)?.[1]
    if (ref) {
      parent = ref.toUpperCase()
      continue
    }
    const level = word.startsWith('!') ? PRIORITY_WORDS[word.slice(1).toLowerCase()] : undefined
    if (level) {
      priority = level
      continue
    }
    if (word) words.push(word)
  }
  return { title: words.join(' '), priority, tags, links, project, parent }
}

const byOrder = (a: Todo, b: Todo): number => a.order - b.order

export function edgeOrder(todos: readonly Todo[], status: Status, edge: 'first' | 'last', except?: string): number {
  const orders = todos.filter((t) => t.status === status && t.id !== except).map((t) => t.order)
  if (orders.length === 0) return 0
  return edge === 'first' ? Math.min(...orders) - 1 : Math.max(...orders) + 1
}

/** Null when no title remains. A `+project` in the text beats the parent's project, which beats `project`; a sub-issue starts with its parent's labels. */
export function addTodo(
  todos: readonly Todo[],
  text: string,
  now: number,
  id: string,
  project: string | null = null,
  status: Status = 'ready',
  parent: Todo | null = null
): Todo | null {
  const quick = parseQuickAdd(text)
  if (!quick.title) return null
  const name = quick.project ?? parent?.project ?? project
  return {
    id,
    ref: '',
    title: quick.title,
    status,
    priority: quick.priority,
    tags: parent ? [...new Set([...parent.tags, ...quick.tags])] : quick.tags,
    description: '',
    notes: '',
    links: quick.links,
    sessions: [],
    project: name ? canonicalProject(todos, name) : null,
    assignee: null,
    comments: [],
    review: null,
    progress: null,
    parentId: parent?.id ?? null,
    order: edgeOrder(todos, status, 'last'),
    createdAt: now,
    updatedAt: now,
    doneAt: status === 'done' ? now : null
  }
}

export type TodoPatch = {
  title?: string
  status?: Status
  priority?: Priority | null
  tags?: string[]
  description?: string
  notes?: string
  links?: string[]
  project?: string | null
  assignee?: Assignee | null
}

/** Validates an outside patch; a string names the first bad field. */
export function parsePatch(input: unknown): TodoPatch | string {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return 'expected an object'
  const r = input as Record<string, unknown>
  const patch: TodoPatch = {}
  if ('title' in r) {
    if (typeof r.title !== 'string' || !r.title.trim()) return 'title must be a non-empty string'
    patch.title = r.title.trim()
  }
  if ('status' in r) {
    if (!isStatus(r.status)) return `status must be one of ${STATUSES.map((s) => `"${s}"`).join(', ')}`
    patch.status = r.status
  }
  if ('priority' in r) {
    const priority = r.priority
    if (priority !== null && !isPriority(priority)) return 'priority must be "high", "med", "low" or null'
    patch.priority = priority
  }
  if ('tags' in r) {
    const tags = r.tags
    if (!Array.isArray(tags) || !tags.every((t) => typeof t === 'string')) return 'tags must be a list of strings'
    patch.tags = [...new Set(tags.map((t: string) => t.replace(/^#+/, '').trim().toLowerCase()).filter(Boolean))]
  }
  for (const field of TEXT_FIELDS) {
    if (!(field in r)) continue
    const text = r[field]
    if (typeof text !== 'string') return `${field} must be a string (markdown)`
    if (text.length > TEXT_MAX) return `${field} must be at most ${TEXT_MAX} characters`
    patch[field] = text
  }
  if ('project' in r) {
    const project = r.project
    if (project !== null && typeof project !== 'string') return 'project must be a name (string) or null'
    const name = typeof project === 'string' ? project.replace(/\s+/g, ' ').trim() : ''
    if (name.length > PROJECT_MAX) return `project must be at most ${PROJECT_MAX} characters`
    patch.project = name || null
  }
  if ('assignee' in r) {
    const assignee = parseAssignee(r.assignee)
    if (r.assignee !== null && !assignee) return 'assignee must be "me", "bot:<id>" from bots.list, or null'
    patch.assignee = assignee
  }
  if ('links' in r) {
    const links = r.links
    if (!Array.isArray(links) || !links.every((l) => typeof l === 'string')) return 'links must be a list of URLs'
    const urls: string[] = []
    for (const text of links) {
      const url = normalizeLink(text)
      if (!url) return `not a link: ${text.slice(0, 80)} (use an http(s) URL or owner/repo#123)`
      if (!urls.includes(url)) urls.push(url)
    }
    if (urls.length > LINKS_MAX) return `at most ${LINKS_MAX} links`
    patch.links = urls
  }
  return patch
}

/** A new status puts the to-do first in it and sets or clears `doneAt`; a real change stamps `updatedAt`. */
export function updateTodo(
  todos: readonly Todo[],
  id: string,
  patch: TodoPatch,
  now: number
): { todos: Todo[]; todo: Todo } | null {
  const old = todos.find((t) => t.id === id)
  if (!old) return null
  const todo: Todo = { ...old, ...patch }
  if (patch.project) todo.project = canonicalProject(todos.filter((t) => t.id !== id), patch.project)
  if (patch.status && patch.status !== old.status) {
    todo.order = edgeOrder(todos, patch.status, 'first', id)
    todo.doneAt = patch.status === 'done' ? now : null
    if (patch.status === 'doing') todo.progress = startedProgress(now)
  }
  const keys = Object.keys(patch) as (keyof TodoPatch)[]
  if (keys.some((k) => JSON.stringify(todo[k]) !== JSON.stringify(old[k]))) todo.updatedAt = now
  return { todos: todos.map((t) => (t.id === id ? todo : t)), todo }
}

/** Moves `id` into `status` before `beforeId` (null: last). */
export function moveTodo(
  todos: readonly Todo[],
  id: string,
  status: Status,
  beforeId: string | null,
  now: number
): { todos: Todo[]; todo: Todo } | null {
  const moved = updateTodo(todos, id, { status }, now)
  if (!moved) return null
  const column = moved.todos.filter((t) => t.status === status && t.id !== id).sort(byOrder)
  const at = beforeId === null ? -1 : column.findIndex((t) => t.id === beforeId)
  const prev = at === -1 ? column[column.length - 1] : column[at - 1]
  const next = at === -1 ? undefined : column[at]
  const order =
    prev && next ? (prev.order + next.order) / 2 : prev ? prev.order + 1 : next ? next.order - 1 : 0
  const old = todos.find((t) => t.id === id)
  const changed = order !== old?.order || status !== old.status
  const todo = { ...moved.todo, order, updatedAt: changed ? now : moved.todo.updatedAt }
  return { todos: moved.todos.map((t) => (t.id === id ? todo : t)), todo }
}

const sameSession = (a: Pick<Session, 'terminalId' | 'sessionId' | 'workspaceId'>, b: Session): boolean =>
  (a.terminalId !== null && a.terminalId === b.terminalId) ||
  (a.sessionId !== null && a.sessionId === b.sessionId) ||
  (a.terminalId === null && a.sessionId === null && b.terminalId === null && b.sessionId === null && a.workspaceId === b.workspaceId)

/** Puts `session` first, replacing records of the same terminal or session; a working agent starts the to-do. */
export function linkSession(
  todos: readonly Todo[],
  id: string,
  session: Omit<Session, 'at'>,
  now: number
): { todos: Todo[]; todo: Todo } | null {
  const old = todos.find((t) => t.id === id)
  if (!old) return null
  const same = old.sessions.filter((s) => sameSession(session, s))
  const linked: Session = {
    ...session,
    terminalId: session.terminalId ?? same.find((s) => s.terminalId)?.terminalId ?? null,
    sessionId: session.sessionId ?? same.find((s) => s.sessionId)?.sessionId ?? null,
    at: now
  }
  const sessions = [linked, ...old.sessions.filter((s) => !same.includes(s))].slice(0, SESSIONS_MAX)
  const start = session.state === 'working' && (old.status === 'backlog' || old.status === 'ready')
  const moved = updateTodo(todos, id, start ? { status: 'doing' } : {}, now)
  if (!moved) return null
  const todo = { ...moved.todo, sessions, updatedAt: now }
  return { todos: moved.todos.map((t) => (t.id === id ? todo : t)), todo }
}

/** Null when the to-do or the session (by `sessionKey`) is missing. */
export function unlinkSession(
  todos: readonly Todo[],
  id: string,
  key: string,
  now: number
): { todos: Todo[]; todo: Todo } | null {
  const old = todos.find((t) => t.id === id)
  if (!old || !old.sessions.some((s) => sessionKey(s) === key)) return null
  const todo = { ...old, sessions: old.sessions.filter((s) => sessionKey(s) !== key), updatedAt: now }
  return { todos: todos.map((t) => (t.id === id ? todo : t)), todo }
}

export type AgentEvent = {
  terminalId?: string
  sessionId?: string
  state: AgentState
  /** `mainAgent.outcome` of `agent.status.changed`. */
  outcome?: string
}

const FAILED = ['failure', 'cancellation', 'interruption']

/** Records a live agent state on matching sessions and moves their to-dos; null when nothing changes. */
export function applyAgentEvent(todos: readonly Todo[], event: AgentEvent, now: number): Todo[] | null {
  const matches = (s: Session): boolean =>
    (event.terminalId !== undefined && s.terminalId === event.terminalId) ||
    (event.sessionId !== undefined && s.sessionId === event.sessionId)
  let next: Todo[] = [...todos]
  let changed = false
  for (const old of todos) {
    if (isDone(old) || !old.sessions.some(matches)) continue
    let touched = false
    const sessions = old.sessions.map((s) => {
      if (!matches(s)) return s
      const updated = {
        ...s,
        state: event.state,
        terminalId: event.terminalId ?? s.terminalId,
        sessionId: event.sessionId ?? s.sessionId
      }
      if (updated.state === s.state && updated.terminalId === s.terminalId && updated.sessionId === s.sessionId) return s
      touched = true
      return { ...updated, at: now }
    })
    const status =
      event.state === 'working' && (old.status === 'backlog' || old.status === 'ready' || old.status === 'pending' || old.status === 'review')
        ? 'doing'
        : event.state === 'done' && old.status === 'doing' && !FAILED.includes(event.outcome ?? '')
          ? 'review'
          : null
    if (status) {
      touched = true
      next = updateTodo(next, old.id, { status }, now)?.todos ?? next
    }
    if (!touched) continue
    changed = true
    next = next.map((t) => (t.id === old.id ? { ...t, sessions, updatedAt: now } : t))
  }
  return changed ? next : null
}

/** The description, notes and links, one paragraph each; empty ones are blank. */
function promptDetails(todo: Todo): string[] {
  const notes = todo.notes.trim()
  return [
    todo.description.trim(),
    notes ? `Notes:\n${notes}` : '',
    todo.links.length ? `Links:\n${todo.links.map((url) => `- ${url}`).join('\n')}` : ''
  ]
}

/** What a new agent is told: the title, description, notes and links. */
export function agentPrompt(todo: Todo): string {
  return [todo.title, ...promptDetails(todo)].filter(Boolean).join('\n\n')
}

// No `orca plugin dev request` line: a plugin cannot learn its own key or whether it is a development load.
/** What an agent is handed: the address and title, the file in file mode, the description, notes and links, then with `all` its parent or sub-issues. */
export function handoffText(todo: Todo, file?: string | null, all: readonly Todo[] = []): string {
  const parent = parentOf(all, todo)
  const children = childrenOf(all, todo.id)
  const family = parent
    ? [`Sub-issue of ${parent.ref || parent.id}: ${parent.title}`, parent.description.trim()].filter(Boolean).join('\n\n')
    : children.length
      ? `Sub-issues:\n${children.map((c) => `- ${c.ref || c.id} (${STATUS_NAME[c.status]}): ${c.title}`).join('\n')}`
      : ''
  const talk = todo.comments.length
    ? `Comments:\n${todo.comments.slice(-10).map((c) => `- ${c.author === 'me' ? 'Owner' : 'Bot'}: ${c.text}`).join('\n')}`
    : ''
  return [`Private Todo to-do ${todo.ref || todo.id}: ${todo.title}`, file ? `File: ${file}` : '', ...promptDetails(todo), talk, family]
    .filter(Boolean)
    .join('\n\n')
}

// terminal.sendText types text as-is (a newline would submit early): one bracketed paste with CR line breaks and no control bytes, as Orca pastes its own prompts.
/** `text` as a single paste for an agent's prompt. */
export const asPaste = (text: string): string =>
  `\x1b[200~${text.replace(/\r\n?|\n/g, '\r').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')}\x1b[201~`

export const toggledStatus = (todo: Todo): Status => (isDone(todo) ? 'ready' : 'done')

export function cyclePriority(priority: Priority | null): Priority | null {
  if (priority === null) return 'high'
  if (priority === 'high') return 'med'
  if (priority === 'med') return 'low'
  return null
}

export function matchesPriority(todo: Todo, priority: PriorityFilter): boolean {
  if (priority === 'any') return true
  return (todo.priority ?? 'none') === priority
}

export function matchesStatus(todo: Todo, filter: Filter): boolean {
  if (filter === 'all') return true
  if (filter === 'active') return ACTIVE.includes(todo.status)
  return todo.status === filter
}

/** How a list or column is ordered: `manual` is the dragged order. */
export type Sort = 'manual' | 'priority' | 'asks' | 'updated' | 'newest' | 'oldest'
export const SORTS: readonly Sort[] = ['manual', 'priority', 'asks', 'updated', 'newest', 'oldest']
export const parseSort = (value: unknown): Sort => SORTS.find((s) => s === value) ?? 'manual'

const PRIORITY_RANK: Record<string, number> = { high: 0, med: 1, low: 2 }
const rank = (t: Todo): number => (t.priority ? PRIORITY_RANK[t.priority] : 3)

/** Ties keep the dragged order. */
export function sortTodos(todos: Todo[], sort: Sort): Todo[] {
  const key: ((t: Todo) => number) | null =
    sort === 'priority' ? rank
    : sort === 'asks' ? (t) => (unanswered(t) ? 0 : 1)
    : sort === 'updated' ? (t) => -t.updatedAt
    : sort === 'newest' ? (t) => -t.createdAt
    : sort === 'oldest' ? (t) => t.createdAt
    : null
  const ordered = [...todos].sort(byOrder)
  return key ? ordered.sort((a, b) => key(a) - key(b)) : ordered
}

export function visibleTodos(
  todos: readonly Todo[],
  filter: Filter,
  query: string,
  priority: PriorityFilter = 'any',
  sort: Sort = 'manual'
): Todo[] {
  const q = query.trim().toLowerCase().replace(/^#/, '')
  const shown = todos
    .filter((t) => {
      if (!matchesStatus(t, filter) || !matchesPriority(t, priority)) return false
      if (!q) return true
      return (
        t.title.toLowerCase().includes(q) ||
        t.tags.some((tag) => tag.includes(q)) ||
        t.description.toLowerCase().includes(q) ||
        t.notes.toLowerCase().includes(q) ||
        t.links.some((url) => url.toLowerCase().includes(q)) ||
        t.sessions.some((s) => s.workspace.toLowerCase().includes(q) || !!s.agent?.toLowerCase().includes(q))
      )
    })
  return sortTodos(shown, sort)
}

/** `all`, `none`, `project:<name>`, `repo:<owner/repo>` or `workspace:<id>`. */
export type Scope = 'all' | 'none' | `project:${string}` | `repo:${string}` | `workspace:${string}`

export function parseScope(value: unknown): Scope {
  if (value === 'none') return 'none'
  if (typeof value === 'string' && /^(project|repo|workspace):.+/.test(value)) return value as Scope
  return 'all'
}

/** `owner/repo` of a GitHub or GitLab URL, or null. */
export function repoOf(href: string): string | null {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return null
  }
  const parts = url.pathname.split('/').filter(Boolean)
  const host = url.hostname.replace(/^www\./, '')
  if (host === 'github.com') return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : null
  if (host === 'gitlab.com') {
    const dash = parts.indexOf('-')
    const project = dash === -1 ? parts : parts.slice(0, dash)
    return project.length >= 2 ? project.join('/') : null
  }
  return null
}

/** A repo's short name: the last folder of a local path, else the repo as given. */
export function repoLabel(repo: string): string {
  if (!/^(\/|~|[A-Za-z]:[\\/])/.test(repo)) return repo
  return repo.split(/[\\/]/).filter(Boolean).pop() ?? repo
}

/** `repos`: lower-case project → the repo it is linked to, which a repo focus also matches. */
export function matchesScope(todo: Todo, scope: Scope, repos: ReadonlyMap<string, string> = new Map()): boolean {
  if (scope === 'all') return true
  if (scope === 'none') return todo.project === null
  const [kind, ...rest] = scope.split(':')
  if (kind === 'workspace') return todo.sessions.some((s) => s.workspaceId === rest.join(':'))
  const name = rest.join(':').toLowerCase()
  if (kind === 'project') return todo.project?.toLowerCase() === name
  if (todo.project && repos.get(todo.project.toLowerCase())?.toLowerCase() === name) return true
  return todo.links.some((href) => repoOf(href)?.toLowerCase() === name)
}

/** The focused workspace as the list follows it: its id, else its name and branch; terminal changes keep it. */
export function workspaceKey(context: { workspaceId?: string; displayName: string; branch: string } | null): string | null {
  if (!context) return null
  return context.workspaceId ?? `${context.displayName}\n${context.branch}`
}

/**
 * The scope that follows a workspace (its `workspaces.list` row): a project linked to its repo (one with a folder,
 * then the first by name), else the repo when a to-do links it, else all. Worktrees of a repo share it.
 */
export function followScope(
  row: { project: string | null } | null | undefined,
  projects: readonly { name: string; repo: string | null; folder: string | null }[],
  todos: readonly Todo[]
): Scope {
  const key = row?.project?.toLowerCase()
  if (!key) return 'all'
  const linked = projects
    .filter((p) => p.repo?.toLowerCase() === key)
    .sort((a, b) => Number(b.folder !== null) - Number(a.folder !== null) || a.name.localeCompare(b.name))
  if (linked.length) return `project:${linked[0].name}`
  for (const t of todos) {
    const repo = t.links.flatMap((href) => repoOf(href) ?? []).find((r) => r.toLowerCase() === key)
    if (repo) return `repo:${repo}`
  }
  return 'all'
}

/**
 * Projects (every record, even empty, then any other a to-do names), repos (from links and linked projects) and
 * workspaces with their open counts; a workspace is named by its newest session.
 */
export function scopesOf(
  todos: readonly Todo[],
  records: readonly { name: string; repo: string | null }[] = []
): {
  projects: { name: string; open: number }[]
  repos: { name: string; open: number }[]
  workspaces: { id: string; name: string; open: number }[]
  noProject: number
} {
  const projects = new Map<string, { name: string; open: number }>()
  const repos = new Map<string, { name: string; open: number }>()
  const workspaces = new Map<string, { id: string; name: string; open: number; at: number }>()
  const linked = new Map<string, string>()
  for (const p of records) {
    projects.set(p.name.toLowerCase(), { name: p.name, open: 0 })
    if (p.repo) {
      linked.set(p.name.toLowerCase(), p.repo)
      repos.set(p.repo.toLowerCase(), { name: p.repo, open: 0 })
    }
  }
  let noProject = 0
  for (const t of todos) {
    const open = isDone(t) ? 0 : 1
    if (t.project) {
      const entry = projects.get(t.project.toLowerCase()) ?? { name: t.project, open: 0 }
      entry.open += open
      projects.set(t.project.toLowerCase(), entry)
    } else noProject += open
    const own = t.project ? linked.get(t.project.toLowerCase()) : undefined
    const named = new Map([...t.links.flatMap((href) => repoOf(href) ?? []), ...(own ? [own] : [])].map((r) => [r.toLowerCase(), r]))
    for (const [key, repo] of named) {
      const entry = repos.get(key) ?? { name: repo, open: 0 }
      entry.open += open
      repos.set(key, entry)
    }
    const seen = new Set<string>()
    for (const s of t.sessions) {
      const entry = workspaces.get(s.workspaceId) ?? { id: s.workspaceId, name: s.workspace, open: 0, at: s.at }
      if (s.at > entry.at) Object.assign(entry, { name: s.workspace, at: s.at })
      if (!seen.has(s.workspaceId)) entry.open += open
      seen.add(s.workspaceId)
      workspaces.set(s.workspaceId, entry)
    }
  }
  const byName = (a: { name: string }, b: { name: string }): number => a.name.localeCompare(b.name)
  return {
    projects: [...projects.values()].sort(byName),
    repos: [...repos.values()].sort(byName),
    workspaces: [...workspaces.values()].map(({ id, name, open }) => ({ id, name, open })).sort(byName),
    noProject
  }
}

/** Reuses an existing project's spelling (`nova` → `Nova`). */
export function canonicalProject(todos: readonly Todo[], name: string): string {
  const lower = name.toLowerCase()
  return todos.find((t) => t.project?.toLowerCase() === lower)?.project ?? name
}

export const PROJECT_MAX = 60

export function priorityCounts(todos: readonly Todo[]): Record<Priority | 'none', number> {
  const result = { high: 0, med: 0, low: 0, none: 0 }
  for (const t of todos) result[t.priority ?? 'none']++
  return result
}

export function counts(todos: readonly Todo[]): Record<Filter | Status | 'open', number> {
  const by = (status: Status): number => todos.filter((t) => t.status === status).length
  const done = by('done')
  const backlog = by('backlog')
  return {
    active: todos.length - done - backlog,
    backlog,
    done,
    all: todos.length,
    open: todos.length - done,
    ready: by('ready'),
    doing: by('doing'),
    pending: by('pending'),
    review: by('review')
  }
}

export function statusBarText(todos: readonly Todo[]): { text: string; tooltip: string } {
  const n = counts(todos)
  const parts = [n.open ? `${n.open} open` : 'No open to-dos']
  if (n.doing) parts.push(`${n.doing} in progress`)
  if (n.pending) parts.push(`${n.pending} pending`)
  if (n.review) parts.push(`${n.review} in review`)
  return { text: parts.join(' · '), tooltip: 'Private Todo: toggle sidebar' }
}

/** Group 1: marker and indent; group 2: the tick. */
export const CHECK_LINE = /^(\s*[-*+]\s+)\[( |x|X)\](?=\s|$)/

export function checklist(markdown: string): { done: number; total: number } {
  let done = 0
  let total = 0
  for (const line of markdown.split('\n')) {
    const match = CHECK_LINE.exec(line)
    if (!match) continue
    total++
    if (match[2] !== ' ') done++
  }
  return { done, total }
}

export function toggleChecklistItem(markdown: string, index: number): string {
  let seen = -1
  return markdown
    .split('\n')
    .map((line) => {
      const match = CHECK_LINE.exec(line)
      if (!match || ++seen !== index) return line
      return `${match[1]}[${match[2] === ' ' ? 'x' : ' '}]${line.slice(match[0].length)}`
    })
    .join('\n')
}

/** Removes the index-th checklist line (counted like toggleChecklistItem) and returns its text; out of range changes nothing. */
export function removeChecklistItem(markdown: string, index: number): { markdown: string; text: string } {
  const lines = markdown.split('\n')
  let seen = -1
  const at = lines.findIndex((line) => CHECK_LINE.test(line) && ++seen === index)
  if (at === -1) return { markdown, text: '' }
  const text = lines[at].replace(CHECK_LINE, '').trim()
  lines.splice(at, 1)
  return { markdown: lines.join('\n'), text }
}

export function todoChecklist(todo: Todo): { done: number; total: number } {
  const a = checklist(todo.description)
  const b = checklist(todo.notes)
  return { done: a.done + b.done, total: a.total + b.total }
}

/** A to-do's sub-issues, oldest first. */
export const childrenOf = (todos: readonly Todo[], id: string): Todo[] =>
  todos.filter((t) => t.parentId === id).sort((a, b) => a.createdAt - b.createdAt)

/** The to-do `todo` is a sub-issue of, if it still exists. */
export const parentOf = (todos: readonly Todo[], todo: Todo): Todo | null =>
  todo.parentId ? (todos.find((t) => t.id === todo.parentId) ?? null) : null

/** Why `childId` cannot be a sub-issue of `parentId` (one level, never itself), or null when it can. */
export function parentProblem(todos: readonly Todo[], childId: string, parentId: string): string | null {
  if (childId === parentId) return 'a to-do cannot be its own parent'
  const parent = todos.find((t) => t.id === parentId)
  if (!parent) return `no parent to-do with id ${parentId}`
  const name = parent.ref || parent.id
  if (parent.parentId) return `${name} is itself a sub-issue; sub-issues go one level deep`
  if (todos.some((t) => t.parentId === childId)) return 'a to-do with sub-issues cannot become a sub-issue'
  return null
}

/** How many of a to-do's sub-issues are done. */
export function subProgress(todos: readonly Todo[], id: string): { done: number; total: number } {
  const children = childrenOf(todos, id)
  return { done: children.filter(isDone).length, total: children.length }
}

/** `WEB-12`: prefix and number. */
export const REF_PATTERN = /^([A-Z0-9]{1,6})-([1-9]\d*)$/

const stringOrNull = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)

export function parseSessions(value: unknown): Session[] {
  if (!Array.isArray(value)) return []
  return value
    .flatMap((v): Session[] => {
      if (typeof v !== 'object' || v === null) return []
      const r = v as Record<string, unknown>
      if (typeof r.workspaceId !== 'string' || !r.workspaceId) return []
      return [
        {
          workspaceId: r.workspaceId,
          workspace: typeof r.workspace === 'string' && r.workspace ? r.workspace : r.workspaceId,
          branch: stringOrNull(r.branch),
          agent: stringOrNull(r.agent),
          terminalId: stringOrNull(r.terminalId),
          sessionId: stringOrNull(r.sessionId),
          state: isAgentState(r.state) ? r.state : null,
          at: typeof r.at === 'number' && Number.isFinite(r.at) ? r.at : 0
        }
      ]
    })
    .slice(0, SESSIONS_MAX)
}

/** Drops malformed records and migrates old shapes. */
export function parseTodos(value: unknown): Todo[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((v, index): Todo[] => {
    if (typeof v !== 'object' || v === null) return []
    const r = v as Record<string, unknown>
    if (typeof r.id !== 'string' || typeof r.title !== 'string' || !r.title) return []
    // Legacy: `todo` is now `ready`; `done: true` predates statuses.
    const status: Status = isStatus(r.status) ? r.status : r.status === 'todo' ? 'ready' : r.done === true ? 'done' : 'ready'
    const createdAt = typeof r.createdAt === 'number' ? r.createdAt : 0
    const doneAt = status === 'done' && typeof r.doneAt === 'number' ? r.doneAt : null
    return [
      {
        id: r.id,
        ref: typeof r.ref === 'string' && REF_PATTERN.test(r.ref) ? r.ref : '',
        title: r.title,
        status,
        priority: isPriority(r.priority) ? r.priority : null,
        tags: Array.isArray(r.tags) ? r.tags.filter((t): t is string => typeof t === 'string') : [],
        description: typeof r.description === 'string' ? r.description : '',
        notes: typeof r.notes === 'string' ? r.notes : '',
        links: Array.isArray(r.links)
          ? r.links.flatMap((l): string[] => {
              const url = typeof l === 'string' ? normalizeLink(l) : null
              return url ? [url] : []
            })
          : [],
        sessions: parseSessions(r.sessions),
        project: typeof r.project === 'string' && r.project.trim() ? r.project.trim().slice(0, PROJECT_MAX) : null,
        assignee: parseAssignee(r.assignee),
        comments: parseComments(r.comments),
        review: parseReview(r.review),
        progress: parseProgress(r.progress),
        parentId: typeof r.parentId === 'string' && r.parentId ? r.parentId : null,
        order: typeof r.order === 'number' && Number.isFinite(r.order) ? r.order : index,
        createdAt,
        updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : Math.max(createdAt, doneAt ?? 0),
        doneAt
      }
    ]
  })
}

export const TAG_COLORS = ['gray', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink'] as const
export type TagColor = (typeof TAG_COLORS)[number]

export const TAG_COLORS_KEY = 'tagColors'

export const isTagColor = (v: unknown): v is TagColor => TAG_COLORS.some((c) => c === v)

/** The picked colour, else a stable non-gray one from the name. */
export function tagColor(tag: string, picked: Readonly<Record<string, TagColor>>): TagColor {
  const chosen = picked[tag]
  if (chosen) return chosen
  let hash = 0
  for (const ch of tag) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return TAG_COLORS[1 + (hash % (TAG_COLORS.length - 1))]
}

export function parseTagColors(value: unknown): Record<string, TagColor> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  return Object.fromEntries(
    Object.entries(value).flatMap(([tag, color]): [string, TagColor][] => (tag && isTagColor(color) ? [[tag, color]] : []))
  )
}
