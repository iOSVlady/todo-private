// File storage, pure side: one to-do as a markdown file in its project's connected folder, and what to write, read and delete.
import { canonicalProject, edgeOrder, isStatus, normalizeLink, parentOf, parentProblem, parseTodos, REF_PATTERN, type Priority, type Status, type Todo } from './model'
import { LIST_MARKER, listPath, splitListPath } from './listfile'
import { isConnected, type Project } from './projects'

export const TODO_DIR = '.kanso/todos'

/** Storage key of the files last written or read, by absolute path. */
export const FILES_KEY = 'files'

/** What a file holds; agent sessions, project and order stay in Orca. `parent` is the parent's address; `extra`: front-matter lines Kanso does not know, verbatim. */
export type FileTodo = Pick<
  Todo,
  'id' | 'ref' | 'title' | 'status' | 'priority' | 'tags' | 'links' | 'description' | 'notes' | 'createdAt' | 'updatedAt' | 'doneAt'
> & { parent?: string | null; extra?: string }

/** `todo` as its file holds it: with its parent's address. */
export const fileView = (todos: readonly Todo[], todo: Todo): Todo & { parent: string | null } => ({
  ...todo,
  parent: parentOf(todos, todo)?.ref || null
})

/**
 * A file as last synced: its to-do, content hash, lower-case project and the unknown front-matter lines to write back.
 * `kept`: a file Kanso did not write, left byte for byte until its to-do changes in Kanso; the hash of the to-do as read.
 * A list item is recorded at `file#key` (`listPath`); `lines`: the hash of its lines as last read or written (`itemHash`).
 */
export type SyncRecord = { id: string; hash: string; project: string; extra?: string; kept?: string; lines?: string }
export type Synced = Record<string, SyncRecord>

/** Storage key of each connected project's folder status, by lower-case project. */
export const FOLDER_STATUS_KEY = 'folders.status'
/** Storage key set once `storage.mode` and old file records became connected folders. */
export const MIGRATED_KEY = 'folders.migrated'

/** A file's problem: an `error` line is not read, a `warning` line is read maybe not as meant. `file` is relative to the folder; `ref`: the address on that line; `tasks` set for a file that holds several. */
export type FolderProblem = { file: string; error: string; level: 'error' | 'warning'; line?: number; ref?: string; tasks?: number }

/** `ok`; `no-repo`: no local checkout open in Orca; `no-folder`: a folder that held synced files is gone (writes pause). `imports`: todo.txt files not yet imported, repo-relative, with their task count. */
export type FolderStatus = {
  state: 'ok' | 'no-repo' | 'no-folder'
  files: number
  problems: FolderProblem[]
  imports?: { file: string; tasks: number }[]
  at: number
}
export type FolderStatuses = Record<string, FolderStatus>

const count = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0

/** Problems stored before levels existed read as errors. */
export function parseFolderStatuses(value: unknown): FolderStatuses {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, v]): [string, FolderStatus][] => {
      const r = typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : null
      if (!r || (r.state !== 'ok' && r.state !== 'no-repo' && r.state !== 'no-folder')) return []
      const problems = Array.isArray(r.problems)
        ? r.problems.flatMap((p): FolderProblem[] => {
            const q = typeof p === 'object' && p !== null ? (p as Record<string, unknown>) : null
            if (!q || typeof q.file !== 'string' || typeof q.error !== 'string') return []
            return [
              {
                file: q.file,
                error: q.error,
                level: q.level === 'warning' ? 'warning' : 'error',
                ...(count(q.line) ? { line: q.line } : {}),
                ...(typeof q.ref === 'string' && q.ref ? { ref: q.ref } : {}),
                ...(count(q.tasks) ? { tasks: q.tasks } : {})
              }
            ]
          })
        : []
      const files = typeof r.files === 'number' && Number.isFinite(r.files) ? r.files : 0
      const at = typeof r.at === 'number' && Number.isFinite(r.at) ? r.at : 0
      const imports = Array.isArray(r.imports)
        ? r.imports.flatMap((i): { file: string; tasks: number }[] => {
            const q = typeof i === 'object' && i !== null ? (i as Record<string, unknown>) : null
            return q && typeof q.file === 'string' && typeof q.tasks === 'number' && Number.isFinite(q.tasks) ? [{ file: q.file, tasks: q.tasks }] : []
          })
        : []
      return [[key.toLowerCase(), { state: r.state, files, problems, ...(imports.length ? { imports } : {}), at }]]
    })
  )
}

/** Storage key of the Kanso edits a changed file kept from being written, by to-do id. */
export const CONFLICTS_KEY = 'folders.conflicts'

/** A file's fields, as `Conflict.fields` names them. */
const FILE_FIELDS: readonly (keyof FileTodo)[] = ['id', 'ref', 'title', 'status', 'priority', 'tags', 'links', 'description', 'notes', 'createdAt', 'updatedAt', 'doneAt', 'parent', 'extra']
const isFileField = (v: unknown): v is keyof FileTodo => FILE_FIELDS.includes(v as keyof FileTodo)

/**
 * `file`: the file or list item path (`listPath`) that changed outside; `mine`: the edit not written; `fields`: the
 * fields that edit changed (absent: all of them).
 */
export type Conflict = { file: string; mine: FileTodo; at: number; fields?: (keyof FileTodo)[] }

export function parseConflicts(value: unknown): Record<string, Conflict> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  return Object.fromEntries(
    Object.entries(value).flatMap(([id, v]): [string, Conflict][] => {
      const r = typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : null
      if (!r || typeof r.file !== 'string' || !r.file || typeof r.at !== 'number' || !Number.isFinite(r.at)) return []
      const [todo] = parseTodos([r.mine])
      if (!todo) return []
      const m = r.mine as Record<string, unknown>
      const { sessions: _s, project: _p, parentId: _pa, order: _o, assignee: _a, comments: _c, review: _r, progress: _pg, ...fields } = todo
      const mine: FileTodo = {
        ...fields,
        ...(typeof m.parent === 'string' || m.parent === null ? { parent: m.parent } : {}),
        ...(typeof m.extra === 'string' && m.extra ? { extra: m.extra } : {})
      }
      const changed = Array.isArray(r.fields) ? [...new Set(r.fields.filter(isFileField))] : undefined
      return [[id, { file: r.file, mine, at: r.at, ...(changed ? { fields: changed } : {}) }]]
    })
  )
}

/**
 * `todo` with the fields of `mine`, the edit a changed file kept from being written: only `fields` (all when absent),
 * so a change made in the file to another field stays; its address, parent and place stay.
 */
export function applyMine(todo: Todo, mine: FileTodo, now: number, fields?: readonly (keyof FileTodo)[]): Todo {
  const takes = (field: keyof FileTodo): boolean => !fields || fields.includes(field)
  return {
    ...todo,
    ...(takes('title') ? { title: mine.title } : {}),
    ...(takes('status') ? { status: mine.status, doneAt: mine.status === 'done' ? (mine.doneAt ?? todo.doneAt ?? now) : null } : {}),
    ...(takes('priority') ? { priority: mine.priority } : {}),
    ...(takes('tags') ? { tags: mine.tags } : {}),
    ...(takes('links') ? { links: mine.links } : {}),
    ...(takes('description') ? { description: mine.description } : {}),
    ...(takes('notes') ? { notes: mine.notes } : {}),
    updatedAt: now
  }
}

const trimDir = (dir: string): string => dir.replace(/[\\/]+$/, '')
export const todoPath = (dir: string, ref: string): string => `${trimDir(dir)}/${ref}.md`
export const todoDir = (dir: string): string => trimDir(dir)
const dirOf = (path: string): string => path.slice(0, path.lastIndexOf('/'))
const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

/** Files Refresh never reads: READMEs and similar, and names starting with `_` or `.`. */
export const isSkippedFile = (name: string): boolean =>
  /^[_.]/.test(name) || /^(readme|index|changelog|license|contributing|agents|claude)\.md$/i.test(name)

const NOTES_HEADING = /^## Notes[ \t]*$/

const plain = (s: string, flow: boolean): boolean =>
  s !== '' &&
  s === s.trim() &&
  /^[\p{L}\p{N}]/u.test(s) &&
  !/: |:$| #|["\n\r\t]/.test(s) &&
  !(flow && /[,[\]{}]/.test(s)) &&
  !/^(null|true|false|yes|no|on|off|none)$/i.test(s) &&
  !/^[+-]?(\d|\.\d)/.test(s)

const scalar = (s: string, flow = false): string => (plain(s, flow) ? s : JSON.stringify(s))
const iso = (ms: number | null): string => (ms === null ? '' : new Date(ms).toISOString())
const trimBlock = (s: string): string => s.replace(/^(?:[ \t]*\n)+/, '').trimEnd()
const line = (key: string, value: string): string => (value ? `${key}: ${value}` : `${key}:`)

export function serializeTodo(todo: FileTodo): string {
  const front = [
    line('id', scalar(todo.id)),
    line('ref', todo.ref),
    ...(todo.parent ? [line('parent', todo.parent)] : []),
    line('title', scalar(todo.title)),
    line('status', todo.status),
    line('priority', todo.priority ?? ''),
    line('labels', `[${todo.tags.map((t) => scalar(t, true)).join(', ')}]`),
    todo.links.length ? ['links:', ...todo.links.map((l) => `  - ${scalar(l)}`)].join('\n') : 'links: []',
    // No date at all reads back as none: never the epoch.
    line('created', todo.createdAt ? iso(todo.createdAt) : ''),
    line('updated', todo.updatedAt ? iso(todo.updatedAt) : ''),
    line('completed', todo.doneAt ? iso(todo.doneAt) : ''),
    ...(todo.extra ? [todo.extra] : [])
  ]
  const notes = trimBlock(todo.notes)
  const body = [trimBlock(todo.description), notes ? `## Notes\n\n${notes}` : ''].filter(Boolean).join('\n\n')
  return `---\n${front.join('\n')}\n---\n\n${body}\n`
}

function readScalar(raw: string): string {
  const v = raw.trim()
  if (v.startsWith('"')) return JSON.parse(v) as string
  if (v.startsWith("'") && v.endsWith("'") && v.length > 1) return v.slice(1, -1).replace(/''/g, "'")
  return v
}

/** `[a, "b, c"]` → items. */
function readFlow(raw: string): string[] {
  const inner = raw.trim().slice(1, -1)
  const items: string[] = []
  let current = ''
  let quote: string | null = null
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]
    if (quote) {
      current += ch
      if (ch === '\\' && quote === '"') current += inner[++i] ?? ''
      else if (ch === quote) quote = null
    } else if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
    } else if (ch === ',') {
      items.push(current)
      current = ''
    } else current += ch
  }
  items.push(current)
  return items.map(readScalar).filter(Boolean)
}

const isNull = (v: string): boolean => v === '' || /^(null|~|none)$/i.test(v)

function readDate(raw: string | undefined, name: string): number | string | null {
  const v = raw === undefined ? '' : readScalar(raw)
  if (isNull(v)) return null
  const ms = Date.parse(v)
  return Number.isNaN(ms) ? `${name} is not a date: ${v}` : ms
}

/** A to-do from a file, or what is wrong with it; `id` and `ref` may be empty for a hand-written file. `name`: the file name, for a title. */
export function parseTodoFile(text: string, name?: string): FileTodo | string {
  try {
    return readTodoFile(text, name)
  } catch {
    return 'a quoted value is not valid'
  }
}

/** `status`/`state` values other tools write, as statuses. */
const STATE_ALIASES: Record<string, Status> = {
  open: 'ready',
  todo: 'ready',
  'in-progress': 'doing',
  wip: 'doing',
  started: 'doing',
  blocked: 'backlog',
  waiting: 'backlog',
  later: 'backlog',
  someday: 'backlog',
  closed: 'done',
  done: 'done',
  fixed: 'done'
}
const STATE_HELP = 'status and state also accept open, todo, in-progress, wip, started, blocked, waiting, later, someday, closed, done, fixed'
const KNOWN_KEYS = ['id', 'ref', 'parent', 'title', 'status', 'priority', 'labels', 'links', 'created', 'updated', 'completed']

/** `fix-login.md` → `Fix login`. */
const titleFromName = (name: string): string => {
  const words = baseName(name).replace(/\.md$/i, '').replace(/[-_\s]+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

const LIST_NAME = /^(todo|todos|tasks?|plan|roadmap|backlog|work|inbox|someday)$/i

/** Top-level task lines when a file without front matter is a list of to-dos, else 0. */
function listTasks(lines: string[], name?: string): number {
  let tasks = 0
  let section: string | null = null
  const sections = new Set<string | null>()
  for (const l of lines) {
    if (l.startsWith('## ')) section = l.slice(3).trim()
    else if (/^[-*] \[[ xX]\] /.test(l)) {
      tasks++
      if (section !== null) sections.add(section)
    }
  }
  if (tasks < 2) return 0
  const first = lines.find((l) => l.trim() !== '') ?? ''
  const base = name === undefined ? '' : baseName(name).replace(/\.md$/i, '')
  return !first.startsWith('# ') || LIST_NAME.test(base) || sections.size >= 2 ? tasks : 0
}

/** Top-level tasks of a file without front matter that reads as a list of to-dos, else 0. */
export function fileTasks(text: string, name?: string): number {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  return lines[0]?.trim() === '---' ? 0 : listTasks(lines, name)
}

/** `text` opted in as a list file: the marker added to its front matter, or a front matter holding only it. */
export function markList(text: string): string {
  const lines = text.split('\n')
  if (lines[0]?.trim() !== '---' || lines.findIndex((l, i) => i > 0 && l.trim() === '---') === -1) return `---\n${LIST_MARKER}\n---\n\n${text}`
  const eol = lines[0].endsWith('\r') ? '\r' : ''
  return [lines[0], `${LIST_MARKER}${eol}`, ...lines.slice(1)].join('\n')
}

/** The list file new to-dos go to, of a folder's list files: the only one, else `todo-list.md` (any case), else the first by name. */
export const pickList = (names: readonly string[]): string | null =>
  names.find((n) => n.toLowerCase() === 'todo-list.md') ?? [...names].sort()[0] ?? null

function readTodoFile(text: string, name?: string): FileTodo | string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const fronted = lines[0]?.trim() === '---'
  const end = fronted ? lines.indexOf('---', 1) : 0
  if (end === -1) return 'missing the --- line that closes the frontmatter'
  if (!fronted) {
    const tasks = listTasks(lines, name)
    if (tasks) return `holds ${tasks} tasks; add "${LIST_MARKER}" to its front matter to read it as a list, or split it into files`
  }
  const values: Record<string, string> = {}
  const lists: Record<string, string[]> = {}
  const blocks: { key: string; lines: string[] }[] = []
  let key: string | null = null
  for (const l of lines.slice(1, end)) {
    const item = /^\s+-\s+(.*)$/.exec(l) ?? (key && /^-\s+(.*)$/.exec(l))
    if (item && key) {
      ;(lists[key] ??= []).push(readScalar(item[1]))
      blocks[blocks.length - 1].lines.push(l)
      continue
    }
    const pair = /^([A-Za-z_][\w-]*)\s*:(.*)$/.exec(l)
    if (!pair) {
      if (key && /^\s+\S/.test(l)) blocks[blocks.length - 1].lines.push(l)
      continue
    }
    key = pair[1].toLowerCase()
    values[key] = pair[2].trim()
    blocks.push({ key, lines: [l] })
  }
  const used = new Set(KNOWN_KEYS)
  /** The first of `names` present; marks it read so it is not kept as unknown. */
  const pick = (...names: string[]): string | undefined => {
    const found = names.find((n) => n in values)
    if (found) used.add(found)
    return found
  }
  const list = (name: string | undefined): string[] => {
    if (!name) return []
    const v = values[name] ?? ''
    if (v.startsWith('[')) return readFlow(v)
    if (lists[name]) return lists[name]
    return isNull(v) ? [] : readScalar(v).split(',').map((s) => s.trim()).filter(Boolean)
  }
  const str = (name: string | undefined): string => (name ? readScalar(values[name] ?? '') : '')
  let body = fronted ? lines.slice(end + 1) : lines
  let title = str('title')
  if (!title) {
    const heading = body.findIndex((l) => /^#\s+\S/.test(l))
    if (heading !== -1) {
      title = body[heading].replace(/^#\s+/, '').trim()
      body = [...body.slice(0, heading), ...body.slice(heading + 1)]
    } else if (name) title = titleFromName(name)
  }
  if (!title) return fronted ? 'title is missing' : 'missing frontmatter: the file must start with a --- line'
  const statusKey = str('status') ? 'status' : 'state'
  const raw = str(statusKey === 'status' ? 'status' : pick('state')).toLowerCase()
  const status = !raw ? 'ready' : isStatus(raw) ? raw : STATE_ALIASES[raw]
  if (!status) return `${statusKey} must be backlog, ready, doing, pending, review or done, not ${raw}; ${STATE_HELP}`
  const level = str('priority').toLowerCase()
  const priority: Priority | null = isNull(level) ? null : level === 'medium' ? 'med' : (level as Priority)
  if (priority !== null && !['high', 'med', 'low'].includes(priority)) return `priority must be high, med, low or empty, not ${level}`
  const createdKey = pick('created', 'created_at', 'date')
  const completedKey = pick('completed', 'closed_at', 'done_at')
  const created = readDate(createdKey && values[createdKey], createdKey ?? 'created')
  const updated = readDate(values.updated, 'updated')
  const completed = readDate(completedKey && values[completedKey], completedKey ?? 'completed')
  for (const d of [created, updated, completed]) if (typeof d === 'string') return d
  const ref = str('ref').toUpperCase()
  const parent = str('parent').toUpperCase()
  let split = -1
  for (let i = body.length - 1; i >= 0 && split === -1; i--) if (NOTES_HEADING.test(body[i])) split = i
  const tags = list(pick('labels', 'tags')).map((t) => t.replace(/^#+/, '').trim().toLowerCase())
  const links = [...list('links'), ...list(pick('url')), ...list(pick('html_url'))]
  const createdAt = (created as number | null) ?? 0
  const updatedAt = (updated as number | null) ?? createdAt
  const extra = blocks.filter((b) => !used.has(b.key)).flatMap((b) => b.lines).join('\n')
  return {
    id: str('id'),
    ref: REF_PATTERN.test(ref) ? ref : '',
    ...(isNull(parent) ? {} : { parent }),
    title,
    status,
    priority,
    tags: [...new Set(tags.filter(Boolean))],
    links: [...new Set(links.flatMap((l) => normalizeLink(l) ?? []))],
    description: trimBlock((split === -1 ? body : body.slice(0, split)).join('\n')),
    notes: split === -1 ? '' : trimBlock(body.slice(split + 1).join('\n')),
    createdAt,
    updatedAt,
    doneAt: status === 'done' ? ((completed as number | null) ?? updatedAt) : null,
    ...(extra ? { extra } : {})
  }
}

/** FNV-1a of the file's content, `updated` and unknown keys left out so changes to those alone don't count. */
export function fileHash(todo: FileTodo): string {
  const text = serializeTodo({ ...todo, updatedAt: 0, extra: undefined })
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0
  return hash.toString(16).padStart(8, '0')
}

/** The to-do's fields a person edits in Kanso; address, id and dates left out. */
const keptHash = (todo: FileTodo): string => fileHash({ ...todo, id: '', ref: '', createdAt: 0, doneAt: null })

const inList = (path: string): boolean => splitListPath(path) !== null

const DAY = 86_400_000
/** `ms` at the start of its UTC day: a list holds dates as YYYY-MM-DD. */
const day = (ms: number): number => Math.floor(ms / DAY) * DAY

/**
 * What a list item holds of a to-do: no id; the completion day; no creation date (a line may not have one);
 * a `---` line reads back as `***`.
 */
const listView = <T extends FileTodo>(todo: T): T => ({
  ...todo,
  id: '',
  createdAt: 0,
  updatedAt: 0,
  doneAt: todo.doneAt ? day(todo.doneAt) : null,
  description: todo.description.replace(/^---$/gm, '***'),
  notes: todo.notes.replace(/^---$/gm, '***')
})

/** `todo` as the file at `path` holds it: a list item only its list fields. */
export const viewAt = <T extends FileTodo>(path: string, todo: T): T => (inList(path) ? listView(todo) : todo)

export function parseSynced(value: unknown): Synced {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  return Object.fromEntries(
    Object.entries(value).flatMap(([path, r]): [string, SyncRecord][] => {
      const rec = r as Partial<SyncRecord> | null
      if (typeof rec?.id !== 'string' || typeof rec.hash !== 'string' || typeof rec.project !== 'string') return []
      const base: SyncRecord = { id: rec.id, hash: rec.hash, project: rec.project }
      if (typeof rec.extra === 'string' && rec.extra) base.extra = rec.extra
      if (typeof rec.kept === 'string') base.kept = rec.kept
      if (typeof rec.lines === 'string') base.lines = rec.lines
      return [[path, base]]
    })
  )
}

const withExtra = (rec: SyncRecord, extra: string | undefined): SyncRecord => {
  const { extra: _old, ...rest } = rec
  return extra ? { ...rest, extra } : rest
}

/** The recorded file of to-do `id` in `dir`, if any. */
export function pathOf(synced: Synced, id: string, dir: string): string | undefined {
  const d = trimDir(dir)
  return Object.keys(synced).find((path) => synced[path].id === id && dirOf(path) === d)
}

/** A project renamed: its records follow it. */
export const renameSynced = (synced: Synced, from: string, to: string): Synced =>
  Object.fromEntries(
    Object.entries(synced).map(([path, rec]) => [path, rec.project === from.toLowerCase() ? { ...rec, project: to.toLowerCase() } : rec])
  )

/** A project disconnected or deleted: its records go, its files stay. */
export const dropSynced = (synced: Synced, project: string): Synced =>
  Object.fromEntries(Object.entries(synced).filter(([, rec]) => rec.project !== project.toLowerCase()))

/** The folder for a project's files: its main checkout, else the worktree on main or master, else the first. */
export function pickFolder(candidates: readonly { path: string; branch: string | null; primary: boolean }[]): string | null {
  const pick =
    candidates.find((c) => c.primary) ?? candidates.find((c) => c.branch === 'main' || c.branch === 'master') ?? candidates[0]
  return pick?.path ?? null
}

/** Connected projects only, by lower-case name: `root` is the repo's checkout (main first), `dir` the absolute folder. */
export type Folders = ReadonlyMap<string, { name: string; root: string; dir: string }>

/** A local checkout of a workspace's repo (`project`, as `workspace.list` names it). */
export type Checkout = { project: string; path: string; branch: string | null; primary: boolean }

const byRepo = (checkouts: readonly Checkout[]): Map<string, Checkout[]> => {
  const map = new Map<string, Checkout[]>()
  for (const c of checkouts) map.set(c.project.toLowerCase(), [...(map.get(c.project.toLowerCase()) ?? []), c])
  return map
}

export function resolveFolders(projects: readonly Project[], checkouts: readonly Checkout[]): Folders {
  const repos = byRepo(checkouts)
  const map = new Map<string, { name: string; root: string; dir: string }>()
  for (const p of projects) {
    if (!isConnected(p)) continue
    const root = pickFolder(repos.get(p.repo.toLowerCase()) ?? [])
    if (root) map.set(p.name.toLowerCase(), { name: p.name, root, dir: `${trimDir(root)}/${p.folder}` })
  }
  return map
}

/**
 * Each project the old storage mode synced becomes connected to `.kanso/todos` with its repo pinned
 * (its linked repo, else the repo named like it unless another project links that repo); a project
 * with records but no checkout open keeps them, connected by its linked or guessed repo.
 */
export function migrateToFolders(projects: readonly Project[], synced: Synced, checkouts: readonly Checkout[]): Project[] {
  const repos = byRepo(checkouts)
  const linked = new Set(projects.flatMap((p) => (p.repo ? [p.repo.toLowerCase()] : [])))
  const recorded = new Set(Object.values(synced).map((r) => r.project))
  /** The old rules: the repo each project's files lived in, as `workspace.list` names it. */
  const legacyRepo = (p: Project): string | null => {
    const repo = p.repo?.toLowerCase() ?? (linked.has(p.name.toLowerCase()) ? null : p.name.toLowerCase())
    const list = repo ? repos.get(repo) : undefined
    return list && pickFolder(list) ? (p.repo ?? list[0].project) : null
  }
  return projects.map((p) => {
    if (isConnected(p)) return p
    const repo = legacyRepo(p) ?? (recorded.has(p.name.toLowerCase()) ? (p.repo ?? p.name) : null)
    return repo ? { ...p, repo, folder: TODO_DIR } : p
  })
}

/** A file to write: its path (a list item's `listPath`), its to-do with the parent's address, its text and its record. */
export type FileWrite = { path: string; todo: Todo & { parent: string | null }; text: string; record: SyncRecord }

/**
 * Files to write (changed since last written) and to delete. A to-do keeps its recorded file in its
 * project's folder; a new one gets an item in the folder's list file (`lists`, by folder) when it has one,
 * else `<REF>.md`, or `<REF>-2.md` and so on when `taken` (paths present in the folders) or another record
 * holds that name in any case. A kept file is written only once its to-do changed in Kanso. Deleted: files of to-dos
 * gone or moved to another project, only in connected folders; a project not connected for now keeps its
 * files. A list item's `text` is empty: the worker patches it into its list.
 */
export function planWrites(
  todos: readonly Todo[],
  folders: Folders,
  synced: Synced,
  taken: ReadonlySet<string>,
  lists: ReadonlyMap<string, string> = new Map()
): { write: FileWrite[]; remove: string[] } {
  const desired = new Map<string, Todo & { parent: string | null }>()
  const claimed = new Set(Object.keys(synced))
  // Any case: on Windows and macOS `web-3.md` and `WEB-3.md` are one file.
  const used = new Set([...taken, ...claimed].map((p) => p.toLowerCase()))
  for (const t of todos) {
    const folder = t.project && t.ref ? folders.get(t.project.toLowerCase()) : undefined
    if (!folder) continue
    let path = pathOf(synced, t.id, folder.dir)
    const list = path ? undefined : lists.get(folder.dir)
    const item = list && listPath(list, t.ref)
    if (item && !claimed.has(item) && !desired.has(item)) path = item
    if (!path) {
      const base = todoPath(folder.dir, t.ref).slice(0, -3)
      for (let n = 1; !path; n++) {
        const candidate = n === 1 ? `${base}.md` : `${base}-${n}.md`
        if (!used.has(candidate.toLowerCase())) path = candidate
      }
    }
    desired.set(path, fileView(todos, t))
    used.add(path.toLowerCase())
  }
  const extraOf = (path: string, id: string): string | undefined =>
    synced[path]?.id === id ? synced[path].extra : Object.values(synced).find((r) => r.id === id && r.extra)?.extra
  const write = [...desired].flatMap(([path, todo]) => {
    const view = viewAt(path, todo)
    const hash = fileHash(view)
    const rec = synced[path]
    if (rec?.id === todo.id && (rec.hash === hash || rec.kept === keptHash(view))) return []
    const extra = extraOf(path, todo.id)
    const record = withExtra({ id: todo.id, hash, project: todo.project!.toLowerCase() }, extra)
    return [{ path, todo, text: inList(path) ? '' : serializeTodo({ ...todo, extra }), record }]
  })
  const byId = new Map(todos.map((t) => [t.id, t]))
  const remove = Object.entries(synced)
    .filter(([path, rec]) => {
      if (desired.has(path) || folders.get(rec.project)?.dir !== dirOf(path)) return false
      const todo = byId.get(rec.id)
      return !todo || todo.project?.toLowerCase() !== rec.project
    })
    .map(([path]) => path)
  return { write, remove }
}

/**
 * Why not to overwrite `existing` with `todo`: `unparseable` (a person's half-edited work), `other` (it holds
 * another to-do; Refresh imports it), `gone` (a file Kanso synced is missing; the next read decides), `changed`
 * (changed outside since Kanso read it, whatever its `updated` says); null to write.
 */
export function writeRefusal(existing: string | null, todo: FileTodo, rec: SyncRecord | undefined): 'unparseable' | 'other' | 'gone' | 'changed' | null {
  if (existing === null) return rec ? 'gone' : null
  const parsed = parseTodoFile(existing)
  if (typeof parsed === 'string') return 'unparseable'
  if (parsed.id && parsed.id !== todo.id) return 'other'
  const hash = fileHash(parsed)
  if (hash === fileHash(todo)) return null
  return rec && hash !== rec.hash ? 'changed' : null
}

export const shouldWrite = (existing: string | null, todo: FileTodo, rec: SyncRecord | undefined): boolean => writeRefusal(existing, todo, rec) === null

/** `tasks`: a file without front matter that holds several, reported instead of read. */
export type RefreshSummary = { added: number; updated: number; removed: number; errors: { file: string; error: string; tasks?: number }[] }

/** A list item's problem is its list file's, led by the item's key. */
const errorAt = (path: string, error: string): { file: string; error: string } => {
  const at = splitListPath(path)
  return at ? { file: at.file, error: `${at.key}: ${error}` } : { file: path, error }
}

/**
 * Merges the files read from `dirs`: new ones become to-dos, changed ones update theirs (both
 * changed: newest `updated` wins, or the file when Kanso did not change a kept one), and synced files
 * now missing remove their to-dos. A file read without a record is kept (no write until a Kanso
 * edit), unless Kanso just created it (`created`). List items come as files at `listPath(file, key)`:
 * one changed in its list since last synced wins (a list has no `updated`) and sets only the fields a
 * list holds; one without a record takes the to-do of its address that no file read holds. `held`:
 * list files with lines that did not read, whose missing items stay. `protect`: paths whose to-dos and
 * records stay while missing (an item whose line does not read). `force`: paths whose file wins
 * whatever its `updated` says (read just before a write, so nothing is overwritten).
 */
export function mergeFiles(
  todos: readonly Todo[],
  files: readonly { path: string; project: string; text: string }[],
  dirs: readonly string[],
  synced: Synced,
  now: number,
  newId: () => string,
  created: ReadonlySet<string> = new Set(),
  held: ReadonlySet<string> = new Set(),
  protect: ReadonlySet<string> = new Set(),
  force: ReadonlySet<string> = new Set()
): { todos: Todo[]; synced: Synced; summary: RefreshSummary } {
  let next = [...todos]
  const nextSynced = { ...synced }
  const summary: RefreshSummary = { added: 0, updated: 0, removed: 0, errors: [] }
  const seenIds = new Set<string>()
  /** Parent addresses to resolve once every file is in. */
  const parents: { id: string; file: string; ref: string | null }[] = []
  /** Kept files read this pass; their `kept` hash is taken once parents are resolved. */
  const kept: string[] = []
  const present = new Set(files.filter((f) => !isSkippedFile(baseName(f.path))).map((f) => f.path))
  /** To-dos whose recorded file was read this pass. */
  const recorded = new Set(Object.entries(synced).flatMap(([path, rec]) => (present.has(path) ? [rec.id] : [])))
  for (const file of files) {
    const name = baseName(file.path)
    if (isSkippedFile(name)) continue
    const list = inList(file.path)
    const parsed = parseTodoFile(file.text, name)
    if (typeof parsed === 'string') {
      const tasks = list ? 0 : fileTasks(file.text, name)
      summary.errors.push({ ...errorAt(file.path, parsed), ...(tasks ? { tasks } : {}) })
      continue
    }
    const rec = synced[file.path]
    const project = canonicalProject(next, file.project)
    const lower = project.toLowerCase()
    // Read without a record, a file is matched by id (above) or else by address among the to-dos without a project or in this one.
    const addressed =
      !rec && parsed.ref
        ? next.find(
            (t) => t.ref === parsed.ref && (!t.project || t.project.toLowerCase() === lower) && !seenIds.has(t.id) && !recorded.has(t.id)
          )
        : undefined
    const id = parsed.id || rec?.id || addressed?.id || newId()
    seenIds.add(id)
    const hash = fileHash(viewAt(file.path, parsed))
    const record = withExtra({ id, hash, project: lower }, parsed.extra)
    const local = next.find((t) => t.id === id)
    // A matched to-do moves into the project, even when the file holds it unchanged.
    if (!rec && local && local.project !== project) next = next.map((t) => (t.id === id ? { ...t, project } : t))
    const parentRef = parsed.parent ?? null
    if (!local) {
      parents.push({ id, file: file.path, ref: parentRef })
      const { parent: _new, extra: _x, ...fresh } = parsed
      next.push({
        ...fresh,
        id,
        sessions: [],
        assignee: null,
        comments: [],
        review: null,
        progress: null,
        project,
        parentId: null,
        order: edgeOrder(next, parsed.status, 'last'),
        createdAt: parsed.createdAt || now,
        updatedAt: parsed.updatedAt || now,
        doneAt: parsed.doneAt === null ? null : parsed.doneAt || now
      })
      nextSynced[file.path] = record
      if (!created.has(file.path)) kept.push(file.path)
      summary.added++
      continue
    }
    const localView = viewAt(file.path, fileView(next, local))
    const localHash = fileHash(localView)
    const keptSame = rec?.kept !== undefined && rec.kept === keptHash(localView)
    const fileWins =
      hash !== localHash &&
      (force.has(file.path) || (rec?.hash !== hash && (list || rec?.hash === localHash || keptSame || parsed.updatedAt >= local.updatedAt)))
    if (hash === localHash || fileWins || !rec) {
      nextSynced[file.path] = record
      if (rec ? rec.kept !== undefined : !created.has(file.path)) kept.push(file.path)
    } else nextSynced[file.path] = withExtra(rec, parsed.extra)
    if (!fileWins) continue
    parents.push({ id, file: file.path, ref: parentRef })
    const { parent: _changed, extra: _y, ...fields } = parsed
    // A file without dates keeps Kanso's creation date; a done item keeps Kanso's completion time when its line only has the day; a list item's empty notes keep Kanso's.
    const dates = {
      notes: list && !rec && !parsed.notes ? local.notes : parsed.notes,
      createdAt: parsed.createdAt || local.createdAt,
      doneAt:
        parsed.status !== 'done'
          ? null
          : list
            ? parsed.doneAt && day(parsed.doneAt) !== day(local.doneAt ?? 0)
              ? parsed.doneAt
              : (local.doneAt ?? now)
            : parsed.doneAt || local.doneAt || now
    }
    const todo: Todo = {
      ...local,
      ...fields,
      ...dates,
      id,
      ref: parsed.ref || local.ref,
      project,
      order: parsed.status === local.status ? local.order : edgeOrder(next, parsed.status, 'first', id),
      updatedAt: parsed.updatedAt > local.updatedAt ? parsed.updatedAt : now
    }
    next = next.map((t) => (t.id === id ? todo : t))
    summary.updated++
  }
  for (const p of parents) {
    const parent = p.ref ? next.find((t) => t.ref === p.ref) : undefined
    const problem = !p.ref ? null : parent ? parentProblem(next, p.id, parent.id) : 'no to-do has that address'
    if (problem) summary.errors.push(errorAt(p.file, `parent ${p.ref}: ${problem}`))
    const parentId = parent && !problem ? parent.id : null
    next = next.map((t) => (t.id === p.id && t.parentId !== parentId ? { ...t, parentId } : t))
  }
  for (const path of kept) {
    const local = next.find((t) => t.id === nextSynced[path].id)
    if (local) nextSynced[path] = { ...nextSynced[path], kept: keptHash(viewAt(path, fileView(next, local))) }
  }
  for (const [path, rec] of Object.entries(synced)) {
    const at = splitListPath(path)
    if (present.has(path) || protect.has(path) || !dirs.includes(dirOf(path)) || (at && held.has(at.file))) continue
    delete nextSynced[path]
    if (seenIds.has(rec.id)) continue
    const local = next.find((t) => t.id === rec.id)
    if (!local || local.project?.toLowerCase() !== rec.project) continue
    next = next.filter((t) => t.id !== rec.id)
    summary.removed++
  }
  return { todos: next, synced: nextSynced, summary }
}

/** Names a folder's `.kansoignore` asks Kanso not to read. */
export const KANSO_IGNORE = '.kansoignore'

/** Whether a file name is listed: one name per line, `#` comments, case-insensitive, trailing `*` = prefix. */
export function ignoreList(text: string | null): (name: string) => boolean {
  const exact = new Set<string>()
  const prefixes: string[] = []
  for (const raw of (text ?? '').split(/\r?\n/)) {
    const line = raw.trim().toLowerCase()
    if (!line || line.startsWith('#')) continue
    if (line.endsWith('*')) prefixes.push(line.slice(0, -1))
    else exact.add(line)
  }
  return (name) => {
    const n = name.toLowerCase()
    return exact.has(n) || prefixes.some((p) => n.startsWith(p))
  }
}
