// The list's only writer: panels, the board and AI agents all go through these requests.
import type { HostParams, HostResult } from 'orca/host'
import type { JsonValue } from 'orca'
import type { HostCallError, OrcaWorkerApi, PanelRequestContext } from 'orca/worker'
import {
  addTodo,
  COMMENT_MAX,
  COMMENT_IMAGES,
  jsonBytes,
  keepComments,
  REVIEW_BYTES,
  reviewImages,
  type Review,
  type Comment,
  agentPrompt,
  applyAgentEvent,
  childrenOf,
  asPaste,
  handoffText,
  isStatus,
  isTagColor,
  linkSession,
  matchesScope,
  moveTodo,
  parentOf,
  parentProblem,
  parseQuickAdd,
  parsePatch,
  parseTagColors,
  parseSessions,
  parseTodos,
  scopesOf,
  sessionKey,
  statusBarText,
  STATUSES,
  STORAGE_KEY,
  TAG_COLORS,
  TAG_COLORS_KEY,
  unlinkSession,
  updateTodo,
  visibleTodos,
  isAgentState,
  type AgentEvent,
  type AgentState,
  type Filter,
  type PriorityFilter,
  type Scope,
  type Session,
  type TagColor,
  type Todo,
  reportProgress,
  STEP_MAX,
  isPriority,
  startedProgress,
} from './model'
import { assigneeNamed, botId, botOfWorkspace, BOTS_KEY, joinBots, parseBots, type Bot } from './bots'
import { hasImage, imagePath, keepFile, keepPasted, pairsIn, readImage, sweepImages, textIn } from './review'
import { makeNote, NOTE_MAX, NOTES_KEY, parseNotes, readNotes, updateNote, type Note } from './notes'
import { CONFIG_FILE, decideOffers, declaredFolder, DEFAULT_FOLDER_KEY, DISMISSED_KEY, parseConfig, parseDefaultFolder, parseDismissed, type RepoFolder } from './offers'
import { findByRef, parseRefState, REFS_KEY, renamePrefix, retirePrefix, setPrefix, withRefs, type RefState } from './refs'
import {
  checkProjectName,
  cleanFolder,
  findProject,
  folderOwner,
  isConnected,
  parseProjects,
  projectInfos,
  projectRepos,
  PROJECTS_KEY,
  randomProjectColor,
  removeProject,
  renameTodos,
  repoOwner,
  syncProjects,
  type Project,
  type ProjectInfo
} from './projects'
import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join as joinPath } from 'node:path'
import { ensureFile, fileStamp, isMainCheckout, listMarkdown, readText, removeFile, scanTree, writeAtomic } from './filesync'
import { rankFolders } from './folders'
import { isListFile, itemHash, listItemFile, listPath, parseList, patchList, splitListPath, type ListChange, type ListItem, type ListTodo } from './listfile'
import { convertBrief, setupBrief } from './convert'
import { manifestVersion } from './version'
import {
  applyMine,
  CONFLICTS_KEY,
  dropSynced,
  FILES_KEY,
  fileHash,
  fileView,
  FOLDER_STATUS_KEY,
  ignoreList,
  isSkippedFile,
  KANSO_IGNORE,
  markList,
  mergeFiles,
  MIGRATED_KEY,
  migrateToFolders,
  parseConflicts,
  parseFolderStatuses,
  parseSynced,
  parseTodoFile,
  pathOf,
  pickList,
  planWrites,
  renameSynced,
  resolveFolders,
  serializeTodo,
  TODO_DIR,
  todoPath,
  viewAt,
  writeRefusal,
  type Checkout,
  type Conflict,
  type FileTodo,
  type FileWrite,
  type FolderStatus,
  type FolderStatuses,
  type Folders,
  type RefreshSummary,
  type Synced,
  type SyncRecord
} from './todofile'
import { kebabName, parseTodoTxt } from './todotxt'
import { readChunked, writeChunked } from './store'
import { askOrca, BEFORE_KEY, computerName, connectHub, HUB_KEY, parseHub, readShared, snapshots, SYNC_STATE_KEY, type Client } from './sync'

export const STATUS_ITEM = 'open-count'
const PASTE_CHUNK = 4000
/** Storage key of each imported todo.txt's content hash, by absolute path. */
const IMPORTED_KEY = 'folders.imported'

/** FNV-1a of `text`. */
function textHash(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0
  return hash.toString(16).padStart(8, '0')
}

const FILTERS: readonly string[] = ['active', 'backlog', 'done', 'all'] satisfies Filter[]
const PRIORITY_FILTERS: readonly string[] = ['any', 'high', 'med', 'low', 'none'] satisfies PriorityFilter[]

const invalid = (message: string): Error => Object.assign(new Error(message), { code: 'invalid_params' })

const fields = (input: unknown): Record<string, unknown> =>
  typeof input === 'object' && input !== null && !Array.isArray(input) ? (input as Record<string, unknown>) : {}

function idOf(input: unknown): string {
  const id = fields(input).id
  if (typeof id !== 'string' || !id) throw invalid('id must be a to-do id from todos.list')
  return id
}

function textOf(input: unknown, name: string, hint: string): string {
  const value = fields(input)[name]
  if (typeof value !== 'string' || !value.trim()) throw invalid(`${name} must be ${hint}`)
  return value.trim()
}

/** Rejects with the host's code and a message that says what failed and why. */
function hostFailed(what: string, error: unknown): Error {
  const code = (error as Partial<HostCallError>)?.code ?? 'action_failed'
  const reason = error instanceof Error ? error.message : String(error)
  const hint =
    code === 'capability_denied' || code === 'consent_required'
      ? ' Allow Private Todo its workspace and agent permissions in Orca, then try again.'
      : ''
  return Object.assign(new Error(`Could not ${what}: ${reason}.${hint}`), { code })
}

const host = <T>(what: string, call: Promise<T>): Promise<T> =>
  call.catch((error: unknown) => {
    throw hostFailed(what, error)
  })

/** The focused workspace's row, matched by name and branch when its ids differ. */
const focusedIn = <W extends { id: string; name: string; branch: string | null }>(
  list: readonly W[],
  context: HostResult<'workspace.readContext'>
): W | undefined =>
  list.find((w) => w.id === context?.workspaceId) ?? list.find((w) => w.name === context?.displayName && w.branch === context?.branch)

/** The large view's tab: an empty file the board editor opens by name (the manifest's `filenames`), the same path in every workspace. */
export const BOARD_FILE = '.kanso/To-dos'
/** Keeps that file, and itself, out of git; written once and never overwritten. */
const BOARD_IGNORE = '.kanso/.gitignore'
const BOARD_IGNORE_TEXT = '# Private Todo: the large view opens To-dos as a tab; it stays empty and out of git.\nTo-dos\n.gitignore\n'

const FILES_DEBOUNCE_MS = 300
/** How often connected folders are looked at while files change or Kanso is used, how often after IDLE_MS of neither, and how long a changed file must be still before it is read. */
const POLL_MS = 2000
const IDLE_POLL_MS = 5000
const IDLE_MS = 60_000
const STABLE_MS = 500
/** The file fields a Kanso edit can change; status carries its completion date. */
const EDIT_FIELDS = ['title', 'status', 'priority', 'tags', 'links', 'description', 'notes', 'parent'] as const satisfies readonly (keyof FileTodo)[]
type EditField = (typeof EDIT_FIELDS)[number]
/** A to-do as its file holds it: with the parent's address. */
type FileTodoView = Todo & { parent: string | null }

/** Storage key of the flag set once the panel has asked whether to show the Guide. */
export const GUIDE_SEEN_KEY = 'guide.seen'

const PLUGIN_KEY = 'local.todo-private'
/** On a client, answered here: from the copy, or because they concern this computer's own workspaces and agents too. */
const LOCAL: ReadonlySet<string> = new Set([
  'todos.list', 'todos.projects', 'projects.list', 'tags.colors', 'notes.list',
  'workspaces.list', 'board.open', 'sessions.recent', 'sessions.open', 'agents.running',
  'todos.start', 'todos.claim', 'todos.send', 'todos.linkSession',
  'guide.firstRun', 'version.get', 'sync.connect', 'sync.disconnect', 'sync.snapshot'
])
/** Passed on, but they change nothing. */
const READS: ReadonlySet<string> = new Set(['bots.list', 'review.image', 'todos.get', 'folders.offers', 'folders.default', 'projects.folders'])

/** Where Orca keeps each bot's folder, with its `bot.json`. */
let botsHome = joinPath(homedir(), '.orca', 'bots')
/** Tests point it at their own folder. */
export const setBotsHome = (dir: string): void => {
  botsHome = dir
}

const newId = (): string => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export type PollClock = { now(): number; setTimeout(fn: () => void, ms: number): number; clearTimeout(id: number): void }
const realClock: PollClock = { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) }

/**
 * Runs `look` POLL_MS apart, IDLE_POLL_MS apart after IDLE_MS without `wake`; sooner when it returns a shorter delay, and not again after it returns null.
 * `wake` marks a change or a request: a look due later than POLL_MS from now moves up.
 */
export function pollPacer(
  look: () => Promise<number | null>,
  onError: (error: unknown) => void,
  clock: PollClock = realClock
): { start(): void; wake(): void; stop(): void } {
  let active = clock.now()
  let timer: number | undefined
  let due = 0
  let running = false
  let stopped = false
  const pace = (): number => (clock.now() - active < IDLE_MS ? POLL_MS : IDLE_POLL_MS)
  const schedule = (delay: number): void => {
    due = clock.now() + delay
    timer = clock.setTimeout(run, delay)
  }
  function run(): void {
    timer = undefined
    running = true
    look().then(
      (next) => {
        running = false
        if (next !== null && !stopped) schedule(Math.min(next, pace()))
      },
      (error: unknown) => {
        running = false
        onError(error)
        if (!stopped) schedule(pace())
      }
    )
  }
  return {
    start: () => {
      if (!stopped && !running && timer === undefined) schedule(pace())
    },
    wake: () => {
      active = clock.now()
      if (timer === undefined || due <= active + POLL_MS) return
      clock.clearTimeout(timer)
      schedule(POLL_MS)
    },
    stop: () => {
      stopped = true
      if (timer !== undefined) clock.clearTimeout(timer)
      timer = undefined
    }
  }
}

let stopFiles: (() => Promise<void>) | undefined
let stopPoll: (() => void) | undefined
const stopSync = new Set<() => void>()

/** Stops looking at the folders and writes pending files before the worker stops. */
export async function deactivate(): Promise<void> {
  stopPoll?.()
  for (const stop of stopSync) stop()
  stopSync.clear()
  await stopFiles?.()
}

export default function activate(orca: OrcaWorkerApi): void {
  let queue: Promise<unknown> = Promise.resolve()
  /** `orca.panels.handle`; a to-do or project request brings the folder looks back to POLL_MS. */
  const handle = ((name: string, handler: (input: unknown, context: PanelRequestContext) => unknown) =>
    orca.panels.handle(name, async (input, context) => {
      await joined
      if (client && !LOCAL.has(name)) return client.request(name, input, !READS.has(name))
      if (/^(todos|projects)\./.test(name)) poller.wake()
      return handler(input, context)
    })) as OrcaWorkerApi['panels']['handle']

  /** Set while this computer works on another one's list (see sync.ts). */
  let client: Client | null = null
  const join = (value: unknown): void => {
    client?.stop()
    const hub = parseHub(value)
    client = hub && connectHub(hub, PLUGIN_KEY, orca.storage, (text) => orca.log(text))
  }
  const joined: Promise<void> = orca.storage.get(HUB_KEY).then(join, (error: unknown) => orca.log(`Could not read the sync setting: ${message(error)}`))
  const shared = snapshots(orca.storage)
  orca.storage.onDidChange(({ key }) => shared.changed(key))
  stopSync.add(() => {
    client?.stop()
    shared.stop()
  })
  const load = async (): Promise<Todo[]> => parseTodos(await readChunked(orca.storage, STORAGE_KEY))
  const loadProjects = async (): Promise<Project[]> => parseProjects(await orca.storage.get(PROJECTS_KEY))
  const loadRefs = async (): Promise<RefState> => parseRefState(await orca.storage.get(REFS_KEY))

  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = queue.then(fn)
    queue = run.catch(() => undefined)
    return run
  }

  /** Stores the list with every to-do's ref and a record for each project it names, then queues its files; `projects` replaces the records. */
  const save = async (todos: Todo[], projects?: Project[]): Promise<Todo[]> => {
    const synced = syncProjects(todos, projects ?? (await loadProjects()))
    if (projects || synced.added) await orca.storage.set(PROJECTS_KEY, synced.projects)
    const refs = withRefs(synced.todos, await loadRefs())
    await writeChunked(orca.storage, STORAGE_KEY, refs.todos)
    if (refs.changed) await orca.storage.set(REFS_KEY, refs.state)
    scheduleFiles()
    return refs.todos
  }

  /** The value each file field held before Kanso first edited it since the file was last written or read, by id: a conflict's Use mine takes only these. */
  const edited = new Map<string, Map<EditField, unknown>>()
  /** The file fields `after` holds differently from `before`. */
  const changedFields = (before: Todo, after: Todo): EditField[] =>
    EDIT_FIELDS.filter((f) => (f === 'parent' ? before.parentId !== after.parentId : JSON.stringify(before[f]) !== JSON.stringify(after[f])))
  /** Notes the fields a Kanso edit took each to-do from `before` to `after`, and what they held before its first edit. */
  const noteEdits = (before: readonly Todo[], after: readonly Todo[]): void => {
    const old = new Map(before.map((t) => [t.id, t]))
    for (const t of after) {
      const prev = old.get(t.id)
      if (!prev || prev === t) continue
      const changed = changedFields(prev, t)
      if (!changed.length) continue
      const values = edited.get(t.id) ?? new Map<EditField, unknown>()
      // The file's value before the edit: for a parent, its address.
      for (const f of changed) if (!values.has(f)) values.set(f, f === 'parent' ? (parentOf(before, prev)?.ref ?? null) : prev[f])
      edited.set(t.id, values)
    }
  }

  /** Runs `fn` on the stored list, queued behind other writes, and stores the result; a to-do result comes back with its ref. */
  const change = <T>(fn: (todos: Todo[]) => { todos: Todo[]; result: T }): Promise<T> =>
    serial(async () => {
      const before = await load()
      const { todos, result } = fn(before)
      noteEdits(before, todos)
      const saved = await save(todos)
      const id = typeof result === 'object' && result !== null && 'ref' in result && 'id' in result ? result.id : undefined
      return (saved.find((t) => t.id === id) ?? result) as T
    })

  handle('todos.list', async (input) => {
    const repos = projectRepos(await loadProjects())
    const { filter, priority, query, project, repo } = fields(input)
    const scope: Scope =
      typeof project === 'string' && project ? `project:${project}` : typeof repo === 'string' && repo ? `repo:${repo}` : 'all'
    return visibleTodos(
      (await load()).filter((t) => matchesScope(t, scope, repos)),
      typeof filter === 'string' && FILTERS.includes(filter) ? (filter as Filter) : 'all',
      typeof query === 'string' ? query : '',
      typeof priority === 'string' && PRIORITY_FILTERS.includes(priority) ? (priority as PriorityFilter) : 'any'
    )
  })

  // Every project, even one without to-dos; a project's linked repo counts among the repos.
  handle('todos.projects', async () => scopesOf(await load(), await loadProjects()))

  /** The project `name` in `input` names, or a refusal. */
  const projectIn = (projects: readonly Project[], input: unknown): Project => {
    const { name } = fields(input)
    if (typeof name !== 'string' || !name.trim()) throw invalid('name must be a project name from projects.list')
    const project = findProject(projects, name)
    if (!project) throw invalid(`no project named ${name.trim()}; see projects.list`)
    return project
  }
  const colorIn = (input: unknown): TagColor | undefined => {
    const { color } = fields(input)
    if (color === undefined) return undefined
    if (!isTagColor(color)) throw invalid(`color must be one of ${TAG_COLORS.join(', ')}`)
    return color
  }
  /** Undefined when absent; null unlinks. */
  const repoIn = (input: unknown, projects: readonly Project[], project?: Project): string | null | undefined => {
    const { repo } = fields(input)
    if (repo === undefined || repo === null) return repo
    if (typeof repo !== 'string' || !repo.trim()) throw invalid('repo must be a repository (`project`) from workspaces.list, or null')
    const owner = repoOwner(projects, repo.trim(), project)
    if (owner) throw invalid(`${repo.trim()} is already linked to ${owner.name}`)
    return repo.trim()
  }

  /** Each project with its open and total to-dos and, when connected, its folder's last status. */
  const infos = async (projects: readonly Project[], todos: readonly Todo[]): Promise<ProjectInfo[]> => {
    const status = await loadStatus()
    return projectInfos(projects, todos).map((p) => ({ ...p, sync: isConnected(p) ? (status[p.name.toLowerCase()] ?? null) : null }))
  }

  // By name, with open and total to-dos, folder and sync status.
  handle('projects.list', () => serial(async () => infos(await loadProjects(), await load())))

  handle('projects.add', (input) =>
    serial(async () => {
      const projects = await loadProjects()
      const checked = checkProjectName(projects, fields(input).name)
      if (typeof checked === 'string') throw invalid(checked)
      const project: Project = {
        name: checked.name,
        color: colorIn(input) ?? randomProjectColor(),
        repo: repoIn(input, projects) ?? null,
        folder: null,
        createdAt: Date.now()
      }
      await orca.storage.set(PROJECTS_KEY, [...projects, project])
      return { ...project, open: 0, total: 0, sync: null }
    })
  )

  /** The repo named like `name`, when one is open in Orca: a renamed project keeps the folder it was guessed. */
  const repoNamed = async (name: string): Promise<string | null> => {
    const list = await orca.host.call('workspace.list').catch(() => null)
    return list?.workspaces.find((w) => w.project?.toLowerCase() === name.toLowerCase())?.project ?? null
  }

  /** The repo a folder request means: `repo` in `input`, else the project's linked repo, else the repo named like it. */
  const repoFor = async (input: unknown, project: Project): Promise<string> => {
    const { repo } = fields(input)
    if (repo !== undefined && repo !== null && (typeof repo !== 'string' || !repo.trim())) {
      throw invalid('repo must be a repository (`project`) from workspaces.list')
    }
    const name = (typeof repo === 'string' ? repo.trim() : null) ?? project.repo ?? (await repoNamed(project.name))
    if (!name) throw invalid(`Link ${project.name} to a repository first`)
    return name
  }

  /** Where `project` lands as `folder` in `repo`: that repo's local checkout and the absolute folder, or a refusal. */
  const placeIn = (project: Project, repo: string, folder: string, list: readonly Checkout[]): { root: string; dir: string } => {
    const place = resolveFolders([{ ...project, repo, folder }], list).get(project.name.toLowerCase())
    if (!place) throw invalid(`${repo} is not open on this computer in Orca`)
    return place
  }

  /** The `.md` names in the folder `project` would connect, null when it does not exist yet; refuses a taken repo or folder. */
  const checkTarget = async (projects: readonly Project[], project: Project, repo: string, folder: string, list: readonly Checkout[]): Promise<string[] | null> => {
    const owner = repoOwner(projects, repo, project)
    if (owner) throw invalid(`${repo} is already linked to ${owner.name}`)
    const other = folderOwner(projects, repo, folder, project)
    if (other) throw invalid(`${repo}/${folder} is already connected to ${other.name}`)
    const { dir } = placeIn(project, repo, folder, list)
    return listFolder(dir).catch((error: unknown) => {
      if ((error as { code?: string } | null)?.code === 'ENOTDIR') throw invalid(`${folder} is a file, not a folder`)
      throw error
    })
  }

  const folderIn = (input: unknown): string => {
    const { folder } = fields(input)
    const cleaned = cleanFolder(folder === undefined ? TODO_DIR : folder)
    if (typeof cleaned !== 'string') throw invalid(cleaned.error)
    return cleaned
  }

  /** Writes `prefix` into the repo's `.kanso/config.json`, keeping other keys and their order; creates the file. */
  const writeConfigPrefix = async (root: string, prefix: string): Promise<void> => {
    const path = `${root.replace(/[\\/]+$/, '')}/${CONFIG_FILE}`
    const text = await readText(path)
    let value: unknown = {}
    if (text !== null) {
      try {
        value = JSON.parse(text)
      } catch {
        throw invalid(`${CONFIG_FILE} is not valid JSON`)
      }
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw invalid(`${CONFIG_FILE} must be an object, such as { "prefix": "TASK" }`)
    }
    await writeAtomic(path, `${JSON.stringify({ ...(value as Record<string, unknown>), prefix }, null, 2)}\n`)
  }

  // Sets the prefix new to-dos get; the old one stays the project's, so its to-dos keep their addresses. A connected
  // project writes the prefix into its repo's config.
  handle('projects.setPrefix', (input) =>
    serial(async () => {
      const projects = await loadProjects()
      const project = projectIn(projects, input)
      const { prefix } = fields(input)
      if (typeof prefix !== 'string') throw invalid('prefix must be 2 to 6 uppercase letters or digits, starting with a letter')
      const state = setPrefix(await loadRefs(), project.name, prefix)
      if ('error' in state) throw invalid(state.error)
      const value = state.prefixes[project.name.toLowerCase()]
      if (isConnected(project)) {
        const { root } = placeIn(project, project.repo, project.folder, await checkouts())
        await writeConfigPrefix(root, value)
      }
      await orca.storage.set(REFS_KEY, state)
      return { name: project.name, prefix: value, next: state.next[value] ?? 1 }
    })
  )

  // A rename moves its to-dos and keeps their refs and the prefix; `repo: null` unlinks (and disconnects); a new repo reconnects the same folder there.
  handle('projects.update', (input) => {
    const { rename } = fields(input)
    if (rename !== undefined && typeof rename !== 'string') throw invalid('rename must be the new name')
    if ('folder' in fields(input)) throw invalid('use projects.connect to change the folder')
    return serial(async () => {
      const projects = await loadProjects()
      const project = projectIn(projects, input)
      const color = colorIn(input)
      const repo = repoIn(input, projects, project)
      const checked = rename === undefined ? { name: project.name } : checkProjectName(projects, rename, project)
      if (typeof checked === 'string') throw invalid(checked.replace(/^name/, 'rename'))
      const renamed = checked.name !== project.name
      const moved = checked.name.toLowerCase() !== project.name.toLowerCase()
      const relink = isConnected(project) && repo !== undefined && repo?.toLowerCase() !== project.repo.toLowerCase()
      const list = relink && repo ? await checkouts() : []
      if (relink && repo && project.folder) await checkTarget(projects, project, repo, project.folder, list)
      const guessed = moved && repo === undefined && !project.repo && !repoOwner(projects, project.name, project) ? await repoNamed(project.name) : null
      const updated: Project = {
        ...project,
        name: checked.name,
        color: color ?? project.color,
        repo: repo === undefined ? (project.repo ?? guessed) : repo,
        folder: repo === null ? null : project.folder
      }
      const next = projects.map((p) => (p === project ? updated : p))
      if (relink) {
        await flush()
        await forget(project.name.toLowerCase())
      }
      if (moved) await renameRecords(project.name.toLowerCase(), checked.name.toLowerCase())
      if (!renamed) await orca.storage.set(PROJECTS_KEY, next)
      else {
        if (moved) await orca.storage.set(REFS_KEY, renamePrefix(await loadRefs(), project.name, checked.name))
        await save(renameTodos(await load(), project.name, checked.name), next)
      }
      if (relink && repo) await readFolders(resolveFolders(next, list), checked.name.toLowerCase())
      return (await infos([updated], await load()))[0]
    })
  })

  // A connected project's to-dos are deleted from Kanso (their files stay); else they move to No project. Its prefix is not given again.
  handle('projects.remove', (input) =>
    serial(async () => {
      const projects = await loadProjects()
      const project = projectIn(projects, input)
      await flush()
      await forget(project.name.toLowerCase())
      const removed = removeProject(await load(), projects, project)
      await orca.storage.set(REFS_KEY, retirePrefix(await loadRefs(), project.name))
      await save(removed.todos, removed.projects)
      return { removed: 1, moved: removed.moved }
    })
  )

  // The repo's folders that look like to-dos, best first; `repo` alone is enough, `name` adds that project's folder as current.
  handle('projects.folders', async (input) => {
    const { name, repo: given } = fields(input)
    if (name === undefined && (typeof given !== 'string' || !given.trim())) {
      throw invalid('repo must be a repository (`project`) from workspaces.list, or name a project from projects.list')
    }
    const project = name === undefined ? null : projectIn(await loadProjects(), input)
    // With no project named, a stand-in: only the repo matters for the scan.
    const place: Project = project ?? { name: '', color: 'gray', repo: null, folder: null, createdAt: 0 }
    const repo = project ? await repoFor(input, project) : (given as string).trim()
    const { root } = placeIn(place, repo, place.folder ?? TODO_DIR, await checkouts())
    const { dirs, truncated } = await scanTree(root)
    const current = project?.repo?.toLowerCase() === repo.toLowerCase() ? project.folder : null
    return { repo, root, suggestions: rankFolders(dirs, current), truncated }
  })

  // Syncs the project with `folder` (default .kanso/todos) in its repo: reads it, then writes its to-dos there; the same folder again reads it.
  const connect = (input: unknown) =>
    serial(async () => {
      await migrate()
      const projects = await loadProjects()
      const project = projectIn(projects, input)
      const folder = folderIn(input)
      const repo = await repoFor(input, project)
      const list = await checkouts()
      const names = await checkTarget(projects, project, repo, folder, list)
      await flush()
      const key = project.name.toLowerCase()
      const sameRepo = project.repo?.toLowerCase() === repo.toLowerCase()
      // A new folder starts without records; so does a folder that is gone, which connecting creates again.
      if (!sameRepo || project.folder !== folder || names === null) await forget(key)
      const updated: Project = { ...project, repo: sameRepo ? project.repo : repo, folder }
      const next = projects.map((p) => (p === project ? updated : p))
      await orca.storage.set(PROJECTS_KEY, next)
      const { summary, written } = await readFolders(resolveFolders(next, list), key)
      poller.start()
      return { project: (await infos([updated], await load()))[0], read: summary, written }
    })
  handle('projects.connect', connect)

  // Stops syncing: the project, its to-dos and the folder's files all stay.
  handle('projects.disconnect', (input) =>
    serial(async () => {
      const projects = await loadProjects()
      const project = projectIn(projects, input)
      if (!isConnected(project)) throw invalid(`${project.name} is not connected to a folder`)
      await flush()
      await forget(project.name.toLowerCase())
      const updated: Project = { ...project, folder: null }
      await orca.storage.set(PROJECTS_KEY, projects.map((p) => (p === project ? updated : p)))
      return (await infos([updated], await load()))[0]
    })
  )

  // Repo-declared folders: open repos whose `.kanso/config.json`, or the default folder, names a folder that exists are offered for connecting.
  const loadDefaultFolder = async (): Promise<string | null> => parseDefaultFolder(await orca.storage.get(DEFAULT_FOLDER_KEY))
  const loadDismissed = async (): Promise<string[]> => parseDismissed(await orca.storage.get(DISMISSED_KEY))

  /** Each open local repo's declared or default folder, once per repo, read from the checkout its folder would sync with. */
  const repoFolders = async (): Promise<RepoFolder[]> => {
    const list = await checkouts()
    const fallback = await loadDefaultFolder()
    const found: RepoFolder[] = []
    for (const repo of new Map(list.map((c) => [c.project.toLowerCase(), c.project])).values()) {
      const place = resolveFolders([{ name: repo, color: 'gray', repo, folder: TODO_DIR, createdAt: 0 }], list).get(repo.toLowerCase())
      if (!place) continue
      const root = place.root.replace(/[\\/]+$/, '')
      const text = await readText(`${root}/${CONFIG_FILE}`).catch(() => null)
      const declared = text === null ? { todos: null } : parseConfig(text)
      if ('error' in declared) continue
      const folder = declared.todos ?? fallback
      if (!folder) continue
      const exists = await listMarkdown(`${root}/${folder}`).then(
        (names) => names !== null,
        () => false
      )
      found.push({ repo, folder, source: declared.todos ? 'config' : 'default', exists, ...('project' in declared && declared.project ? { project: declared.project } : {}) })
    }
    return found
  }
  const offers = async () => decideOffers(await repoFolders(), await loadProjects(), await loadDismissed())

  handle('folders.offers', async () => ({ offers: await offers() }))

  // Connects every offer, or those of `repos`, as projects.connect does: the folder is read, its files are not rewritten; a missing project is created.
  handle('folders.connectOffers', async (input) => {
    const { repos } = fields(input)
    if (repos !== undefined && (!Array.isArray(repos) || repos.some((r) => typeof r !== 'string' || !r.trim()))) {
      throw invalid('repos must be repo names from folders.offers')
    }
    const all = await offers()
    const names = repos === undefined ? null : new Set((repos as string[]).map((r) => r.trim().toLowerCase()))
    for (const name of names ?? []) if (!all.some((o) => o.repo.toLowerCase() === name)) throw invalid(`${name} has no folder to connect; see folders.offers`)
    const connected: ProjectInfo[] = []
    for (const offer of all.filter((o) => !names || names.has(o.repo.toLowerCase()))) {
      await serial(async () => {
        const projects = await loadProjects()
        if (findProject(projects, offer.project)) return
        const project: Project = { name: offer.project, color: randomProjectColor(), repo: offer.repo, folder: null, createdAt: Date.now() }
        await orca.storage.set(PROJECTS_KEY, [...projects, project])
      })
      connected.push((await connect({ name: offer.project, repo: offer.repo, folder: offer.folder })).project)
    }
    return { connected }
  })

  handle('folders.dismissOffer', (input) => {
    const repo = textOf(input, 'repo', 'a repo name from folders.offers')
    return serial(async () => {
      const dismissed = await loadDismissed()
      if (dismissed.some((r) => r.toLowerCase() === repo.toLowerCase())) return { dismissed }
      const next = [...dismissed, repo]
      await orca.storage.set(DISMISSED_KEY, next)
      return { dismissed: next }
    })
  })

  // An empty folder clears it.
  handle('folders.setDefault', (input) => {
    const { folder } = fields(input)
    if (folder !== null && typeof folder !== 'string') throw invalid('folder must be a folder inside the repo, such as agent/todos, or null')
    const cleaned = typeof folder === 'string' && folder.trim() ? cleanFolder(folder) : null
    if (cleaned !== null && typeof cleaned !== 'string') throw invalid(cleaned.error)
    return serial(async () => {
      await orca.storage.set(DEFAULT_FOLDER_KEY, cleaned)
      return { folder: cleaned }
    })
  })

  handle('folders.default', async () => ({ folder: await loadDefaultFolder() }))

  /** The to-do an id or address (any case) names. */
  const byIdOrRef = (todos: readonly Todo[], key: string): Todo | undefined =>
    todos.find((t) => t.id === key) ?? findByRef(todos, key)

  /** The parent `key` names for `childId`, or invalid_params saying why it cannot be. */
  const parentFor = (todos: readonly Todo[], childId: string, key: string): Todo => {
    const parent = byIdOrRef(todos, key)
    if (!parent) throw invalid(`parent: no to-do with id or address ${key}`)
    const problem = parentProblem(todos, childId, parent.id)
    if (problem) throw invalid(`parent: ${problem}`)
    return parent
  }

  handle('todos.add', async (input) => {
    const { text, project, status, parent } = fields(input)
    const assignee = await assigneeIn(fields(input).assignee)
    if (typeof text !== 'string' && typeof fields(input).title !== 'string') throw invalid('text must be a string, such as "Fix login #auth !high +nova"')
    if (project !== undefined && project !== null && typeof project !== 'string') throw invalid('project must be a name or null')
    if (status !== undefined && !isStatus(status)) throw invalid(`status must be one of ${STATUSES.join(', ')}`)
    if (parent !== undefined && parent !== null && (typeof parent !== 'string' || !parent.trim())) {
      throw invalid('parent must be a to-do id or address, such as "WEB-12"')
    }
    // From the New to-do page: the title is taken as written, with its own fields beside it.
    const form = fields(input)
    const plain = typeof form.title === 'string' ? form.title.trim().slice(0, 300) : null
    const description = typeof form.description === 'string' ? form.description.slice(0, 20_000) : ''
    const priority = form.priority === undefined || form.priority === null ? null : isPriority(form.priority) ? form.priority : undefined
    if (priority === undefined) throw invalid('priority must be "high", "med", "low" or null')
    const tags = Array.isArray(form.tags) ? [...new Set(form.tags.filter((t): t is string => typeof t === 'string').map((t) => t.trim().replace(/^#/, '').toLowerCase()).filter((t) => /^[\p{L}\p{N}_-]{1,40}$/u.test(t)))].slice(0, 20) : []
    const shots = Array.isArray(form.images) ? form.images : []
    if (shots.length > COMMENT_IMAGES || !shots.every((i) => typeof i === 'string' && hasImage(i))) throw invalid(`images must be a list of at most ${COMMENT_IMAGES} ids from comments.imagePart`)
    if (plain !== null) {
      if (!plain) throw invalid('title must not be empty')
      return change((todos) => {
        const made = addTodo(todos, 'x', Date.now(), newId(), typeof project === 'string' ? project.trim() || null : null, status)
        if (!made) throw invalid('could not make the to-do')
        const todo: Todo = { ...made, title: plain, description, priority, tags, links: [] }
        // Pictures from the New to-do page go in as the owner's first comment.
        if (shots.length) todo.comments = [{ id: newId(), author: 'me', text: '', at: todo.createdAt, info: false, images: shots as string[] }]
        if (assignee) todo.assignee = assignee
        if (status === 'doing') todo.progress = startedProgress(todo.createdAt)
        return { todos: [...todos, todo], result: todo }
      })
    }
    if (typeof text !== 'string') throw invalid('text must be a string')
    return change((todos) => {
      const id = newId()
      const key = (typeof parent === 'string' ? parent.trim() : null) ?? parseQuickAdd(text).parent
      const parentTodo = key ? parentFor(todos, id, key) : null
      const todo = addTodo(todos, text, Date.now(), id, typeof project === 'string' ? project.trim() || null : null, status, parentTodo)
      if (!todo) throw invalid('text needs a title besides #tags, !priority, +project, ^parent and links')
      if (assignee) todo.assignee = assignee
      return { todos: [...todos, todo], result: todo }
    })
  })

  const loadBots = async (): Promise<Bot[]> => parseBots(await orca.storage.get(BOTS_KEY))
  /** Asks Orca again and stores what changed, so every open view and the other computer follow. */
  const listBots = async (): Promise<Bot[]> => {
    const [listed, folders] = await Promise.all([askOrca(['bot', 'list']), readdir(botsHome).catch((): string[] => [])])
    const files = await Promise.all(
      folders.map((f) =>
        readFile(joinPath(botsHome, f, 'bot.json'), 'utf8').then(
          (text): unknown => JSON.parse(text),
          () => null
        ).catch(() => null)
      )
    )
    const bots = joinBots(listed, files)
    if (JSON.stringify(bots) !== JSON.stringify(await loadBots())) await orca.storage.set(BOTS_KEY, bots)
    return bots
  }
  handle('bots.list', () => listBots())
  /** `me` or a bot by name or id; null when none is given. */
  const assigneeIn = async (value: unknown): Promise<Todo['assignee']> => {
    if (value === undefined || value === null) return null
    if (typeof value !== 'string') throw invalid('assignee must be "me", a bot name or null')
    const named = assigneeNamed(value, await loadBots()) ?? assigneeNamed(value, await listBots())
    if (!named) throw invalid(`no bot ${value}; see bots.list`)
    return named
  }

  // Writes the to-do into its bot's Home Chat as a message from the owner; a busy bot takes it after its current turn.
  handle('todos.handOff', async (input) => {
    const todo = await todoOf(idOf(input))
    const id = botId(todo.assignee)
    if (!id) throw invalid('assign the to-do to a bot first')
    const bot = await tellBot(id, `This to-do is assigned to you.\n\n${handoffText(todo, await fileOf(todo), await load())}\n\n${howToComment(todo)}\n\n${howToProgress(todo)}\n\n${howToReview(todo)}`)
    return { bot: bot.name }
  })

  /** How an agent asks the owner under the to-do. */
  const howToComment = (todo: Todo): string =>
    `To ask or answer your owner, comment on the card: orca plugin dev request ${PLUGIN_KEY} comments.add --data '${JSON.stringify({ id: todo.id, author: '<your bot name>', text: '<text>' })}'. The board then shows that you wait for an answer; add "info":true when you need none, and "images":["/absolute/path.png"] to show pictures. When your owner answers about this card in a chat (often from the phone), copy their words here first with "author":"me","via":"chat", then your own reply.`

  const howToProgress = (todo: Todo): string =>
    `While you work, tell the board how far you are after each step: orca plugin dev request ${PLUGIN_KEY} progress.set --data '${JSON.stringify({ id: todo.id, author: '<your bot name>', percent: 40, left: 25, step: '<what you do now>' })}'. percent is 0-100 of the whole task, left is your honest guess of minutes still needed. It does not move the card: set the status yourself with todos.update.`

  // The bot's report of how far it is; the card counts the time down from it.
  handle('progress.set', async (input) => {
    const id = idOf(input)
    const given = fields(input)
    const by = await assigneeIn(given.author)
    if (!by) throw invalid('author must be your bot name')
    const num = (key: string, max: number): number | null => {
      const v = given[key]
      if (v === undefined || v === null) return null
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > max) throw invalid(`${key} must be a number from 0 to ${max}`)
      return v
    }
    const percent = num('percent', 100)
    const left = num('left', 60 * 24 * 14)
    const step = typeof given.step === 'string' ? given.step.trim().slice(0, STEP_MAX) : ''
    if (percent === null && left === null && !step) throw invalid('give percent, left (minutes) or step')
    return change((todos) => {
      const old = todos.find((t) => t.id === id)
      if (!old) throw invalid(`no to-do with id ${id}`)
      // A report never moves the card: the bot sets the status itself, the bar shows only while in progress.
      const now = Date.now()
      const next: Todo = { ...old, progress: reportProgress(old.progress, { percent, step, left }, now), updatedAt: now }
      return { todos: todos.map((t) => (t.id === id ? next : t)), result: next }
    })
  })

  /** How an agent shows its work for the owner to check. */
  const howToReview = (todo: Todo): string =>
    `When your owner has to look at the result, put it on the card before you move it to review: orca plugin dev request ${PLUGIN_KEY} review.set --data '${JSON.stringify({ id: todo.id, author: '<your bot name>', pairs: [{ title: '<what changed>', before: { image: '/absolute/before.png' }, after: { image: '/absolute/after.png' } }], repro: '1. <how to see the old problem>', test: '1. <what the owner does>\n2. <what they should see>' })}'. A side may be {"text":"…"} instead of an image.`

  // Replaces what the owner is shown on the to-do; with nothing given it is cleared.
  handle('review.set', async (input) => {
    const id = idOf(input)
    await todoOf(id)
    const by = await assigneeIn(fields(input).author)
    if (!by) throw invalid('author must be your bot name')
    const repro = textIn(fields(input).repro, 'repro')
    const test = textIn(fields(input).test, 'test')
    const pairs = await pairsIn(fields(input).pairs, newId)
    const review: Review | null = pairs.length || repro || test ? { by, at: Date.now(), pairs, repro, test } : null
    if (jsonBytes(review) > REVIEW_BYTES) throw invalid('too much text: shorten it, or show it as images')
    const todo = await change((todos) => {
      const old = todos.find((t) => t.id === id)
      if (!old) throw invalid(`no to-do with id ${id}`)
      const next: Todo = { ...old, review, updatedAt: Date.now() }
      return { todos: todos.map((t) => (t.id === id ? next : t)), result: next }
    })
    void load()
      .then((todos) => sweepImages(new Set(todos.flatMap(reviewImages))))
      .catch((error: unknown) => orca.log(`Could not tidy the review pictures: ${message(error)}`))
    return todo
  })

  handle('review.image', async (input) => ({ src: await readImage(textOf(input, 'image', 'a picture id from a to-do’s review')) }))

  /** Whom the owner's comment is for: the bot that has the to-do, else the last one that wrote on it, else the one whose agent worked on it, else the first. */
  const listener = async (todo: Todo): Promise<string | null> => {
    const wrote = [...todo.comments].reverse().find((c) => c.author !== 'me')?.author ?? todo.review?.by ?? null
    const known = botId(todo.assignee) ?? botId(wrote) ?? (todo.sessions[0] ? botId(await botIn(todo.sessions[0].workspaceId)) : null)
    // A card the owner keeps for themself only reaches a bot that already took part in it.
    if (known || todo.assignee === 'me') return known
    return (await loadBots())[0]?.id ?? null
  }

  // `author` is "me" or a bot. The owner's comment goes on to a bot (see `listener`); it is kept even when the bot cannot be reached.
  handle('comments.add', async (input) => {
    const id = idOf(input)
    const given = fields(input)
    const text = typeof given.text === 'string' ? given.text.trim() : ''
    const shots = Array.isArray(given.images) ? given.images : []
    if (shots.length > COMMENT_IMAGES || !shots.every((i) => typeof i === 'string' && i)) throw invalid(`images must be a list of at most ${COMMENT_IMAGES}: ids from comments.image, or absolute paths`)
    if (!text && !shots.length) throw invalid('text must be the comment')
    if (text.length > COMMENT_MAX) throw invalid(`text must be at most ${COMMENT_MAX} characters`)
    const author = await assigneeIn(fields(input).author)
    if (!author) throw invalid('author must be your bot name, or "me" for the owner')
    const images: string[] = []
    for (const shot of shots as string[]) {
      if (shot.startsWith('/')) images.push(await keepFile(shot, newId()))
      else if (hasImage(shot)) images.push(shot)
      else throw invalid(`no picture ${shot}; upload it with comments.image first`)
    }
    // A bot copying the owner's words from a chat: kept as the owner's, never sent back to the bot.
    const via = given.via === undefined || given.via === null ? null : given.via
    if (via !== null && (via !== 'chat' || author !== 'me')) throw invalid('via must be "chat", with author "me": the owner\'s words a bot copies from a chat')
    const comment: Comment = { id: newId(), author, text, at: Date.now(), info: author !== 'me' && given.info === true, images, ...(via ? { via } : {}) }
    const todo = await change((todos) => {
      const old = todos.find((t) => t.id === id)
      if (!old) throw invalid(`no to-do with id ${id}`)
      const next: Todo = { ...old, comments: keepComments([...old.comments, comment]), updatedAt: comment.at }
      return { todos: todos.map((t) => (t.id === id ? next : t)), result: next }
    })
    const to = author === 'me' && !via ? await listener(todo) : null
    if (!to) return { todo, sent: null, problem: null }
    const name = `${todo.ref || todo.id}: ${todo.title}`
    try {
      const bot = await tellBot(to, `My comment on the Private Todo card ${name}\n\n${text}${images.length ? `\n\nPictures (open them to see): ${images.map(imagePath).join(' ')}` : ''}\n\nAnswer on the card, not only here. Read it and its earlier comments with todos.list. ${howToComment(todo)}`)
      return { todo, sent: bot.name, problem: null }
    } catch (error) {
      return { todo, sent: null, problem: message(error) }
    }
  })

  // One picture pasted into a comment, made small by the panel; comments.add takes its id.
  handle('comments.image', async (input) => ({ image: await keepPasted(textOf(input, 'image', 'a JPEG data URL'), newId()) }))

  // The panel sends a picture in parts: one panel message has a size limit.
  const uploads = new Map<string, { parts: string[]; at: number }>()
  handle('comments.imagePart', async (input) => {
    const given = fields(input)
    const upload = typeof given.upload === 'string' && /^[\w-]{4,64}$/.test(given.upload) ? given.upload : null
    const { index, total, data } = given
    if (!upload) throw invalid('upload must be an id')
    if (typeof total !== 'number' || !Number.isInteger(total) || total < 1 || total > 40) throw invalid('total must be 1 to 40')
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= total) throw invalid('index must be within total')
    if (typeof data !== 'string' || data.length > 64_000) throw invalid('data must be a part of at most 64000 characters')
    const now = Date.now()
    for (const [key, u] of uploads) if (now - u.at > 10 * 60_000) uploads.delete(key)
    const u = uploads.get(upload) ?? { parts: new Array<string>(total).fill(''), at: now }
    if (u.parts.length !== total) throw invalid('total changed')
    u.parts[index] = data
    u.at = now
    uploads.set(upload, u)
    if (u.parts.some((part) => !part)) return { image: null }
    uploads.delete(upload)
    return { image: await keepPasted(u.parts.join(''), newId()) }
  })

  // The owner has read the bot's comments and has nothing to add.
  handle('comments.settle', (input) => {
    const id = idOf(input)
    return change((todos) => {
      const old = todos.find((t) => t.id === id)
      if (!old) throw invalid(`no to-do with id ${id}`)
      const next: Todo = { ...old, comments: old.comments.map((c) => (c.author === 'me' ? c : { ...c, info: true })) }
      return { todos: todos.map((t) => (t.id === id ? next : t)), result: next }
    })
  })

  /** Writes `text` into a bot's Home Chat as its owner. */
  const tellBot = async (id: string, text: string): Promise<Bot> => {
    const bot = (await listBots()).find((b) => b.id === id)
    if (!bot) throw invalid('that bot is no longer in Orca; assign another one')
    if (bot.paused) throw invalid(`${bot.name} is paused in Orca`)
    const { result } = fields(await askOrca(['bot', 'chats', '--bot', bot.name]))
    const chats = fields(result).chats
    const home = (Array.isArray(chats) ? chats.map(fields) : []).find((c) => c.home === true && c.closed !== true)
    if (typeof home?.id !== 'string') throw invalid(`${bot.name} has no open chat; open the bot in Orca once`)
    await askOrca(['agent', 'send', '--id', `orca_session_id:${home.id}`, '--text', text])
    return bot
  }

  handle('todos.update', async (raw) => {
    const id = idOf(raw)
    const given = fields(raw)
    const input = typeof given.assignee === 'string' ? { ...given, assignee: await assigneeIn(given.assignee) } : given
    const patch = parsePatch(input)
    if (typeof patch === 'string') throw invalid(patch)
    const fieldsIn = fields(input)
    const parent = fieldsIn.parent
    if ('parent' in fieldsIn && parent !== null && (typeof parent !== 'string' || !parent.trim())) {
      throw invalid('parent must be a to-do id or address, such as "WEB-12", or null')
    }
    return change((todos) => {
      const now = Date.now()
      const updated = updateTodo(todos, id, patch, now)
      if (!updated) throw invalid(`no to-do with id ${id}`)
      if (!('parent' in fieldsIn)) return { todos: updated.todos, result: updated.todo }
      const parentId = typeof parent === 'string' ? parentFor(todos, id, parent.trim()).id : null
      if (parentId === updated.todo.parentId) return { todos: updated.todos, result: updated.todo }
      const todo: Todo = { ...updated.todo, parentId, updatedAt: now }
      return { todos: updated.todos.map((t) => (t.id === id ? todo : t)), result: todo }
    })
  })

  handle('todos.move', (input) => {
    const id = idOf(input)
    const { status, beforeId } = fields(input)
    if (status !== undefined && !isStatus(status)) throw invalid(`status must be one of ${STATUSES.join(', ')}`)
    if (beforeId !== undefined && beforeId !== null && typeof beforeId !== 'string') {
      throw invalid('beforeId must be a to-do id, or null for the end')
    }
    return change((todos) => {
      const current = todos.find((t) => t.id === id)
      if (!current) throw invalid(`no to-do with id ${id}`)
      const moved = moveTodo(todos, id, status ?? current.status, beforeId ?? null, Date.now())
      if (!moved) throw invalid(`no to-do with id ${id}`)
      return { todos: moved.todos, result: moved.todo }
    })
  })

  handle('todos.remove', (input) => {
    const id = idOf(input)
    return change((todos) => {
      if (!todos.some((t) => t.id === id)) throw invalid(`no to-do with id ${id}`)
      const kept = todos.filter((t) => t.id !== id).map((t) => (t.parentId === id ? { ...t, parentId: null } : t))
      return { todos: kept, result: { removed: 1 } }
    })
  })

  // `none`: deletes every to-do without a project; sub-issues of a deleted one keep theirs as plain to-dos.
  handle('todos.removeAll', (input) => {
    const { scope } = fields(input)
    if (scope !== 'none') throw invalid(`scope must be 'none'`)
    return change((todos) => {
      const gone = new Set(todos.filter((t) => !t.project).map((t) => t.id))
      const kept = todos
        .filter((t) => !gone.has(t.id))
        .map((t) => (t.parentId && gone.has(t.parentId) ? { ...t, parentId: null } : t))
      return { todos: kept, result: { removed: gone.size } }
    })
  })

  // Without `ids`, clears every done to-do.
  handle('todos.clearDone', (input) => {
    const { ids } = fields(input)
    if (ids !== undefined && (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string'))) {
      throw invalid('ids must be a list of to-do ids')
    }
    const only = ids ? new Set<unknown>(ids) : null
    return change((todos) => {
      const kept = todos.filter((t) => t.status !== 'done' || (only !== null && !only.has(t.id)))
      return { todos: kept, result: { removed: todos.length - kept.length } }
    })
  })

  const workspaces = async (): Promise<{ id: string; name: string; title: string; branch: string | null; project: string | null }[]> => {
    const { workspaces } = await host('list workspaces', orca.host.call('workspace.list'))
    // A worktree's own name is its branch; its project names it apart from the project's other worktrees.
    return workspaces.map((w) => ({ id: w.id, name: w.project ?? w.name, title: w.name, branch: w.branch, project: w.project ?? null }))
  }

  const todoOf = async (id: string): Promise<Todo> => {
    const todo = (await load()).find((t) => t.id === id)
    if (!todo) throw invalid(`no to-do with id ${id}`)
    return todo
  }

  /** Links `session` to `id` through the write queue; a to-do removed meanwhile is refused. */
  const link = async (id: string, session: Omit<Session, 'at'>): Promise<Todo> => {
    if (client) return (await client.request('sync.link', { id, session }, true)) as unknown as Todo
    const bot = (await todoOf(id)).assignee === null ? await botIn(session.workspaceId) : null
    return change((todos) => {
      const linked = linkSession(todos, id, session, Date.now())
      if (!linked) throw invalid(`no to-do with id ${id}`)
      if (!bot || linked.todo.assignee) return { todos: linked.todos, result: linked.todo }
      const todo: Todo = { ...linked.todo, assignee: bot }
      return { todos: linked.todos.map((t) => (t.id === id ? todo : t)), result: todo }
    })
  }
  /** The bot whose workspace it is, so a to-do its agent takes shows it; none when Orca cannot say. */
  const botIn = async (workspaceId: string): Promise<Todo['assignee']> => {
    try {
      const bots = await loadBots()
      return bots.length ? botOfWorkspace(await askOrca(['worktree', 'ps']), workspaceId, bots) : null
    } catch {
      return null
    }
  }

  /** On a client, a list the hub answers `name` with; none while it is away. */
  const hubList = async (name: string, input: JsonValue, key?: string): Promise<Record<string, unknown>[]> => {
    if (!client) return []
    const answer = await client.request(name, input).catch(() => null)
    const list = key === undefined ? answer : fields(answer)[key]
    return Array.isArray(list) ? list.map(fields) : []
  }
  /** On a client, whether `workspaceId` is one of the hub's. */
  const onHub = async (workspaceId: string): Promise<boolean> => client !== null && !(await workspaces()).some((w) => w.id === workspaceId)

  // `focused` is the focused workspace's `workspace.list` id.
  handle('workspaces.list', async () => {
    const [list, context] = await Promise.all([
      workspaces(),
      orca.host.call('workspace.readContext').catch(() => null)
    ])
    const focused = focusedIn(list, context)?.id ?? null
    if (!client) return { workspaces: list, focused }
    const hub = client.hub.label
    const theirs = (await hubList('workspaces.list', null, 'workspaces')).map((w) => ({ ...w, host: hub }))
    return { workspaces: [...theirs, ...list.map((w) => ({ ...w, host: computerName() }))], focused } as JsonValue
  })

  // The large view: the board editor in a tab of the focused workspace, on an empty `.kanso/To-dos` kept out of git.
  handle('board.open', async () => {
    const [{ workspaces: rows }, context] = await Promise.all([
      host('list workspaces', orca.host.call('workspace.list')),
      orca.host.call('workspace.readContext').catch(() => null)
    ])
    const w = focusedIn(rows.map((r) => ({ ...r, name: r.project ?? r.name })), context)
    if (!w) throw invalid('Open a workspace first: the large view opens as one of its tabs')
    if (w.hostId !== null && w.hostId !== 'local') throw invalid('The large view needs a workspace on this computer')
    const root = w.path.replace(/[\\/]+$/, '')
    await ensureFile(`${root}/${BOARD_IGNORE}`, BOARD_IGNORE_TEXT)
    await ensureFile(`${root}/${BOARD_FILE}`, '')
    return host('open the large view', orca.host.call('editor.open', { workspaceId: w.id, path: BOARD_FILE }))
  })

  handle('sessions.recent', async (input) => {
    const { workspaceId } = fields(input)
    if (workspaceId !== undefined && (typeof workspaceId !== 'string' || !workspaceId)) {
      throw invalid('workspaceId must be a workspace id from workspaces.list')
    }
    if (client && typeof workspaceId === 'string' && (await onHub(workspaceId))) return client.request('sessions.recent', { workspaceId })
    const { sessions } = await host(
      'list past agent sessions',
      orca.host.call('agent.listSessions', { ...(workspaceId ? { workspaceId } : {}), limit: 20 })
    )
    return sessions.map((s) => ({
      sessionId: s.sessionId,
      agent: s.agent,
      title: s.title,
      workspaceId: s.workspaceId,
      branch: s.branch,
      updatedAt: s.updatedAt,
      running: s.running
    }))
  })

  handle('todos.start', async (input) => {
    const id = idOf(input)
    const workspaceId = textOf(input, 'workspaceId', 'a workspace id from workspaces.list')
    const agent = textOf(input, 'agent', 'an agent name, such as "claude" or "codex"')
    if (client && (await onHub(workspaceId))) return client.request('todos.start', { id, workspaceId, agent }, true)
    const todo = await todoOf(id)
    const workspace = (await workspaces()).find((w) => w.id === workspaceId)
    if (!workspace) throw invalid(`no workspace with id ${workspaceId}; pick one from workspaces.list`)
    const { terminalId } = await host(
      `start ${agent} in ${workspace.name}`,
      orca.host.call('agent.launch', { workspaceId, agent, prompt: agentPrompt(todo) })
    )
    return link(id, { workspaceId, workspace: workspace.name, branch: workspace.branch, agent, terminalId, sessionId: null, state: 'working' })
  })

  // For an agent already running in Orca: it passes its ORCA_WORKSPACE_ID and ORCA_TERMINAL_HANDLE.
  handle('todos.claim', async (input) => {
    const id = idOf(input)
    const workspaceId = textOf(input, 'workspace', 'the ORCA_WORKSPACE_ID of the agent’s terminal')
    const terminalId = textOf(input, 'terminal', 'the ORCA_TERMINAL_HANDLE of the agent’s terminal')
    const { agent } = fields(input)
    if (agent !== undefined && agent !== null && typeof agent !== 'string') throw invalid('agent must be an agent name, such as "claude"')
    await todoOf(id)
    const list = await workspaces()
    type Running = { terminalId: string | null; agent: string | null; state: Session['state']; sessionId?: string | null }
    const agentsIn = (workspaceId: string): Promise<Running[]> =>
      orca.host.call('agents.list', { workspaceId }).then(
        (r) => r.agents,
        () => []
      )
    let workspace = list.find((w) => w.id === workspaceId)
    let running = workspace ? (await agentsIn(workspace.id)).find((a) => a.terminalId === terminalId) : undefined
    if (!workspace) {
      // The env id may not be a `workspace.list` id: find the workspace whose agents include this terminal.
      const found = await Promise.all(list.map(async (w) => ({ w, a: (await agentsIn(w.id)).find((a) => a.terminalId === terminalId) })))
      const hit = found.find((f) => f.a)
      workspace = hit?.w
      running = hit?.a
    }
    return link(id, {
      workspaceId: workspace?.id ?? workspaceId,
      workspace: workspace?.name ?? workspaceId,
      branch: workspace?.branch ?? null,
      agent: (typeof agent === 'string' && agent.trim()) || running?.agent || null,
      terminalId,
      sessionId: running?.sessionId ?? null,
      state: running?.state ?? 'working'
    })
  })

  handle('todos.linkSession', async (input) => {
    const id = idOf(input)
    const sessionId = textOf(input, 'sessionId', 'a session id from sessions.recent')
    await todoOf(id)
    const { sessions } = await host('list past agent sessions', orca.host.call('agent.listSessions', { limit: 200 }))
    const past = sessions.find((s) => s.sessionId === sessionId)
    if (!past && client) return client.request('todos.linkSession', { id, sessionId }, true)
    if (!past) throw invalid(`no past session with id ${sessionId}; pick one from sessions.recent`)
    if (!past.workspaceId) throw invalid(`session ${sessionId} has no Orca workspace to resume it in`)
    const workspace = (await workspaces()).find((w) => w.id === past.workspaceId)
    return link(id, {
      workspaceId: past.workspaceId,
      workspace: workspace?.name ?? past.branch ?? past.workspaceId,
      branch: workspace?.branch ?? past.branch,
      agent: past.agent,
      terminalId: null,
      sessionId,
      state: null
    })
  })

  handle('todos.unlinkSession', (input) => {
    const id = idOf(input)
    const key = textOf(input, 'key', 'a session key from the to-do’s sessions')
    return change((todos) => {
      if (!todos.some((t) => t.id === id)) throw invalid(`no to-do with id ${id}`)
      const unlinked = unlinkSession(todos, id, key, Date.now())
      if (!unlinked) throw invalid(`to-do ${id} has no session ${key}`)
      return { todos: unlinked.todos, result: unlinked.todo }
    })
  })

  // Focuses the session's terminal, else resumes it by session id, else shows its workspace.
  handle('sessions.open', async (input) => {
    const id = idOf(input)
    const key = textOf(input, 'key', 'a session key from the to-do’s sessions')
    const session = (await todoOf(id)).sessions.find((s) => sessionKey(s) === key)
    if (!session) throw invalid(`to-do ${id} has no session ${key}`)
    if (client && (await onHub(session.workspaceId))) return client.request('sessions.open', { id, key }, true)
    if (session.terminalId) {
      const focus = await orca.host.call('terminal.focus', { terminalId: session.terminalId }).catch(() => ({ focused: false }))
      if (focus.focused) return { how: 'focused' }
    }
    if (session.sessionId && session.agent) {
      const resumed = await host(
        `resume the ${session.agent} session`,
        orca.host.call('agent.resume', {
          workspaceId: session.workspaceId,
          agent: session.agent as HostParams<'agent.resume'>['agent'],
          sessionId: session.sessionId
        })
      )
      await link(id, { ...session, terminalId: resumed.terminalId })
      await orca.host.call('terminal.focus', { terminalId: resumed.terminalId }).catch(() => undefined)
      return { how: 'resumed' }
    }
    await host(`open ${session.workspace}`, orca.host.call('workspace.open', { workspaceId: session.workspaceId }))
    return { how: 'workspace' }
  })

  /** Records an agent's state on the to-dos it works on. */
  const agentEvent = (event: AgentEvent): Promise<void> =>
    serial(async () => {
      const before = await load()
      const next = applyAgentEvent(before, event, Date.now())
      if (!next) return
      if (client) {
        await client.request('sync.agentEvent', event, true)
        return
      }
      noteEdits(before, next)
      await save(next)
    })
  orca.events.on('agent.status.changed', async (event) => {
    await joined
    poller.wake()
    return agentEvent({
      terminalId: event.terminalId,
      sessionId: event.sessionId,
      state: event.mainAgent?.state ?? event.state,
      outcome: event.mainAgent?.outcome
    }).catch((error: unknown) => orca.log(`Could not record an agent status: ${error instanceof Error ? error.message : 'failed'}`))
  })

  handle('tags.colors', async () => parseTagColors(await orca.storage.get(TAG_COLORS_KEY)))

  handle('tags.setColor', (input) => {
    const { tag, color } = fields(input)
    const name = typeof tag === 'string' ? tag.replace(/^#+/, '').trim().toLowerCase() : ''
    if (!name) throw invalid('tag must be a tag name, such as "auth"')
    if (!isTagColor(color)) throw invalid(`color must be one of ${TAG_COLORS.join(', ')}`)
    return serial(async () => {
      const colors = { ...parseTagColors(await orca.storage.get(TAG_COLORS_KEY)), [name]: color }
      await orca.storage.set(TAG_COLORS_KEY, colors)
      return { tag: name, color }
    })
  })

  // Connected folders: each connected project's to-dos as .md files in a folder of its repo, synced both ways.
  const loadSynced = async (): Promise<Synced> => parseSynced(await orca.storage.get(FILES_KEY))
  const loadStatus = async (): Promise<FolderStatuses> => parseFolderStatuses(await orca.storage.get(FOLDER_STATUS_KEY))

  const loadImported = async (): Promise<Record<string, string>> => {
    const value = await orca.storage.get(IMPORTED_KEY)
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).filter((e): e is [string, string] => typeof e[1] === 'string'))
      : {}
  }

  /** The `.md` names in `dir` its `.kansoignore` does not list, or null when it does not exist. */
  const listFolder = async (dir: string): Promise<string[] | null> => {
    const names = await listMarkdown(dir)
    if (names === null) return null
    const ignored = ignoreList(await readText(`${dir}/${KANSO_IGNORE}`))
    return names.filter((name) => !ignored(name))
  }

  /** todo.txt (any case) in the folder and at the repo root, with a done.txt beside it, as absolute paths. */
  const todoTxtFiles = async (folder: { root: string; dir: string }): Promise<string[]> => {
    const found: string[] = []
    for (const dir of new Set([folder.dir, folder.root.replace(/[\\/]+$/, '')])) {
      const names = await readdir(dir).catch(() => [])
      const todo = names.find((n) => n.toLowerCase() === 'todo.txt')
      if (!todo) continue
      found.push(`${dir}/${todo}`)
      const done = names.find((n) => n.toLowerCase() === 'done.txt')
      if (done) found.push(`${dir}/${done}`)
    }
    return found
  }

  /** The folder's todo.txt files whose content changed since they were imported, repo-relative, with their task count. */
  const importsOf = async (folder: { root: string; dir: string }, imported: Record<string, string>): Promise<{ file: string; tasks: number }[]> => {
    const root = folder.root.replace(/[\\/]+$/, '')
    const list: { file: string; tasks: number }[] = []
    for (const path of await todoTxtFiles(folder)) {
      const text = await readText(path)
      if (text === null || imported[path] === textHash(text)) continue
      const tasks = parseTodoTxt(text).length
      if (tasks) list.push({ file: path.slice(root.length + 1), tasks })
    }
    return list
  }

  /** Whether `path` is a file directly in `dir`. */
  const inDir = (path: string, dir: string): boolean => path.startsWith(`${dir}/`) && !path.slice(dir.length + 1).includes('/')
  const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

  /** Local checkouts of the repos open in Orca; a repo's main checkout is marked. */
  const checkouts = async (): Promise<Checkout[]> => {
    const { workspaces } = await host('list workspaces', orca.host.call('workspace.list'))
    const local = workspaces.filter((w) => w.project && (w.hostId === null || w.hostId === 'local'))
    return Promise.all(local.map(async (w) => ({ project: w.project!, path: w.path, branch: w.branch, primary: await isMainCheckout(w.path) })))
  }

  let migrated = false
  /** Once: users of the old `storage.mode` files setting, or with files written, get each mapped project connected to .kanso/todos. */
  const migrate = async (): Promise<void> => {
    if (migrated) return
    if ((await orca.storage.get(MIGRATED_KEY)) !== true) {
      const synced = await loadSynced()
      if ((await orca.settings.get('storage.mode')) === 'files' || Object.keys(synced).length > 0) {
        await orca.storage.set(PROJECTS_KEY, migrateToFolders(await loadProjects(), synced, await checkouts()))
        scheduleFiles()
      }
      await orca.storage.set(MIGRATED_KEY, true)
    }
    migrated = true
  }

  /** Drops a project's file records and folder status; its files stay. */
  const forget = async (key: string): Promise<void> => {
    await orca.storage.set(FILES_KEY, dropSynced(await loadSynced(), key))
    const status = await loadStatus()
    if (!(key in status)) return
    delete status[key]
    await orca.storage.set(FOLDER_STATUS_KEY, status)
  }

  /** A renamed project keeps its file records and folder status. */
  const renameRecords = async (from: string, to: string): Promise<void> => {
    await orca.storage.set(FILES_KEY, renameSynced(await loadSynced(), from, to))
    const status = await loadStatus()
    if (!(from in status)) return
    status[to] = status[from]
    delete status[from]
    await orca.storage.set(FOLDER_STATUS_KEY, status)
  }

  type Problems = FolderStatus['problems']
  /** A list file as read: its project, text and items. */
  type ListRead = { project: string; text: string; items: ListItem[] }

  /** Each file's stamp as Kanso last read or wrote it, by absolute path: another stamp is an outside change. */
  const known = new Map<string, string>()
  /** Outside changes the poller saw, by path: their stamp (`gone` when the file vanished) and when it first saw it. */
  const settling = new Map<string, { sig: string; at: number }>()
  /** To-dos whose next write goes over a change outside: the person chose their own edit. */
  const forced = new Set<string>()

  /** Writes `path` as Kanso; the poller skips this write unless the file held an outside change not read yet. */
  const writeOwn = async (path: string, text: string): Promise<void> => {
    const before = (await fileStamp(path))?.sig
    await writeAtomic(path, text)
    if (before !== known.get(path)) return
    const after = await fileStamp(path)
    if (after) known.set(path, after.sig)
  }

  const loadConflicts = async (): Promise<Record<string, Conflict>> => parseConflicts(await orca.storage.get(CONFLICTS_KEY))

  /** The edit a changed file kept from being written, as a file holds it, with the fields it changed; `prev`: the conflict already kept for it. */
  const conflictOf = (w: FileWrite, prev: Conflict | undefined): Conflict => {
    const { id, ref, title, status, priority, tags, links, description, notes, createdAt, updatedAt, doneAt, parent } = w.todo
    const mine: FileTodo = { id, ref, title, status, priority, tags, links, description, notes, createdAt, updatedAt, doneAt, parent, ...(w.record.extra ? { extra: w.record.extra } : {}) }
    // Not known (edited before a restart, or a conflict kept without them): every field.
    const mineFields = edited.get(id)
    const fields = !mineFields || (prev && !prev.fields) ? undefined : [...new Set([...(prev?.fields ?? []), ...mineFields.keys()])]
    return { file: w.path, mine, at: prev?.at ?? Date.now(), ...(fields ? { fields } : {}) }
  }

  /** A to-do as its list item holds it; `extra`: its `key:value` tokens. A `created:` token stays as the line has it. */
  const listTodo = (todo: Todo & { parent: string | null }, extra: string | undefined): ListTodo => ({
    ref: todo.ref,
    title: todo.title,
    status: todo.status,
    priority: todo.priority,
    tags: todo.tags,
    links: todo.links,
    extra: extra ?? '',
    description: todo.description,
    notes: todo.notes,
    done: todo.status === 'done' && todo.doneAt ? new Date(todo.doneAt).toISOString().slice(0, 10) : null,
    created: undefined,
    parent: todo.parent
  })

  /** After `file` went from `before` to `after`: records of its items whose lines were current take the new ones; one changed outside keeps the old, so a write to it still waits for a read. */
  const relines = (records: Synced, file: string, before: string, after: string): void => {
    for (const [path, rec] of Object.entries(records)) {
      const at = splitListPath(path)
      if (at?.file !== file || rec.lines === undefined || itemHash(before, at.key) !== rec.lines) continue
      const lines = itemHash(after, at.key)
      if (lines !== null) records[path] = { ...rec, lines }
    }
  }

  /**
   * Patches one list file with its items' writes and removals in a single write. An item changed outside since it was
   * read is read first by `writeFiles`; one gone from the file is never recreated, and one that changed again since
   * that read is a conflict and waits for the next read (unless forced); so do all when the file is gone or no longer
   * a list. Records go into `next`, conflicts into `conflicts`, the text written into `wrote`; returns the items
   * written.
   */
  const writeList = async (
    file: string,
    writes: readonly FileWrite[],
    removes: readonly string[],
    synced: Synced,
    next: Synced,
    conflicts: Record<string, Conflict>,
    wrote: Map<string, string>
  ): Promise<number> => {
    const text = await readText(file)
    if (text === null || !isListFile(text)) return 0
    const changes: ListChange[] = []
    const done: { id: string; from: string; key: string; record: SyncRecord }[] = []
    for (const w of writes) {
      const { key } = splitListPath(w.path)!
      const todo = listTodo(w.todo, w.record.extra)
      const rec = synced[w.path]
      if (rec?.id === w.todo.id) {
        const lines = itemHash(text, key)
        if (lines === null) continue
        if (rec.lines !== undefined && lines !== rec.lines && !forced.has(w.todo.id)) {
          conflicts[w.todo.id] = conflictOf(w, conflicts[w.todo.id])
          continue
        }
        changes.push({ kind: 'set', key, todo })
      } else changes.push({ kind: 'add', todo })
      done.push({ id: w.todo.id, from: w.path, key: todo.ref, record: w.record })
    }
    for (const path of removes) {
      const { key } = splitListPath(path)!
      if (itemHash(text, key) !== null) changes.push({ kind: 'remove', key })
    }
    if (changes.length) {
      const patched = patchList(text, changes)
      await writeOwn(file, patched)
      wrote.set(file, patched)
      relines(next, file, text, patched)
      for (const d of done) {
        edited.delete(d.id)
        delete next[d.from]
        const lines = itemHash(patched, d.key)
        next[listPath(file, d.key)] = lines === null ? d.record : { ...d.record, lines }
      }
    }
    for (const path of removes) delete next[path]
    return done.length
  }

  /** The problems of the list `file` (absolute) holding `text`, as a read reports them: its lines', then its items' (a parent not found is a warning). */
  const listProblems = (file: string, text: string, todos: readonly Todo[]): Problems => {
    const { items, errors } = parseList(text)
    const problems: Problems = errors.map((e) => ({ file, error: e.error, level: e.level, line: e.line, ...(e.ref ? { ref: e.ref } : {}) }))
    for (const item of items) {
      const at = { line: item.start + 1, ...(item.ref ? { ref: item.ref } : {}) }
      const parsed = parseTodoFile(listItemFile(item), baseName(listPath(file, item.key)))
      if (typeof parsed === 'string') {
        problems.push({ file, error: parsed, level: 'error', ...at })
        continue
      }
      if (!item.parent) continue
      const parent = todos.find((t) => t.ref === item.parent)
      const self = item.ref ? todos.find((t) => t.ref === item.ref) : undefined
      const problem = parent && self ? parentProblem(todos, self.id, parent.id) : null
      if (!parent) problems.push({ file, error: `parent ${item.parent} not found`, level: 'warning', ...at })
      else if (problem) problems.push({ file, error: `parent ${item.parent}: ${problem}`, level: 'error', ...at })
    }
    return problems.sort((a, b) => (a.line ?? 0) - (b.line ?? 0))
  }

  /** `problems` (files relative) with the list `file`'s replaced by those of `text`, which Kanso just wrote into it. */
  const withListProblems = (problems: Problems, file: string, text: string, todos: readonly Todo[]): Problems => [
    ...problems.filter((p) => p.file !== baseName(file)),
    ...listProblems(file, text, todos).map((p) => ({ ...p, file: baseName(file) }))
  ]

  /** The fields Kanso edited that the file changed too, to another value: the file wins for those and the conflict names them. */
  const clashFields = (mine: FileTodoView, file: FileTodoView, values: ReadonlyMap<EditField, unknown>): EditField[] =>
    [...values].flatMap(([f, base]) => {
      const [a, b] = [mine[f], file[f]]
      if (JSON.stringify(a) === JSON.stringify(b)) return []
      return base === undefined || JSON.stringify(b) !== JSON.stringify(base) ? [f] : []
    })

  /** `file` with Kanso's un-written edits over it, except the fields it changed too (a conflict); every field when the edit is not known. */
  const reapplyEdits = (todos: readonly Todo[], file: Todo, mine: FileTodoView, now: number): { todo: Todo; clash: EditField[] } => {
    const values: ReadonlyMap<EditField, unknown> = edited.get(mine.id) ?? new Map(EDIT_FIELDS.map((f): [EditField, unknown] => [f, undefined]))
    const clash = clashFields(mine, fileView(todos, file), values)
    const keep = [...values.keys()].filter((f) => !clash.includes(f))
    const applied = applyMine(file, mine, now, keep)
    return { todo: keep.includes('parent') ? { ...applied, parentId: mine.parentId } : applied, clash }
  }

  /**
   * Writes changed files and deletes stale ones, then each connected folder's status. A file changed outside since
   * Kanso read it is read first, the file winning, then only the fields edited in Kanso that the file did not change
   * too are applied: one changed on both sides keeps the file's value and is a conflict. A file Kanso synced that is
   * missing is never recreated; the next read decides. A to-do without a file is written as before. A file that does
   * not parse is never overwritten. List items are patched into their list, one write per list; a to-do without a file
   * goes into its folder's list file when it has one. Conflicts of deleted to-dos are dropped. `read`: problems a read
   * just found, by lower-case project (else the last ones stay); `only`: one project. Returns the files and items
   * written.
   */
  const writeFiles = async (
    todos: readonly Todo[],
    synced: Synced,
    map: Folders,
    read: ReadonlyMap<string, Problems> = new Map(),
    only?: string
  ): Promise<number> => {
    const live = new Set<string>()
    const taken = new Set<string>()
    const gone = new Set<string>()
    const listed = new Map<string, string[]>()
    for (const [key, folder] of map) {
      if (only !== undefined && key !== only) continue
      try {
        const names = await listFolder(folder.dir)
        // A folder that held synced files and is gone pauses writes; a new one is created on its first write.
        if (names === null && Object.entries(synced).some(([path, rec]) => rec.project === key && inDir(path, folder.dir))) gone.add(key)
        else live.add(key)
        for (const name of names ?? []) taken.add(`${folder.dir}/${name}`)
        listed.set(key, names ?? [])
      } catch (error) {
        orca.log(`Could not list ${folder.dir}: ${message(error)}`)
      }
    }
    // Read only when a to-do has no file yet: the list file it goes into.
    const lists = new Map<string, string>()
    for (const key of live) {
      const folder = map.get(key)!
      if (!todos.some((t) => t.ref && t.project?.toLowerCase() === key && !pathOf(synced, t.id, folder.dir))) continue
      const found: string[] = []
      for (const name of listed.get(key) ?? []) {
        if (isSkippedFile(name)) continue
        const text = await readText(`${folder.dir}/${name}`).catch(() => null)
        if (text !== null && isListFile(text)) found.push(name)
      }
      const pick = pickList(found)
      if (pick) lists.set(folder.dir, `${folder.dir}/${pick}`)
    }
    const plan = planWrites(todos, new Map([...map].filter(([key]) => live.has(key))), synced, taken, lists)
    /** The records as Kanso last read or wrote them, then as the reads below found them. */
    let base: Synced = { ...synced }
    let next: Synced = { ...synced }
    const refused = new Map<string, Problems>()
    const stored = await loadConflicts()
    const conflicts = { ...stored }
    let written = 0
    let current = [...todos]
    /** Writes whose file or item changed outside: read first, then only the fields edited in Kanso re-applied. */
    const prepared = new Map<string, FileWrite>()
    /** Paths to read again: their file's text, with the project it belongs to. */
    const reads: { path: string; project: string; text: string }[] = []
    const texts = new Map<string, string | null>()
    for (const w of plan.write) {
      if (forced.has(w.todo.id) || base[w.path]?.id !== w.todo.id) continue
      const at = splitListPath(w.path)
      try {
        const file = at?.file ?? w.path
        if (!texts.has(file)) texts.set(file, await readText(file))
        const text = texts.get(file) ?? null
        if (text === null) continue
        if (at) {
          const item = isListFile(text) ? parseList(text).items.find((i) => i.key === at.key) : undefined
          const lines = item ? itemHash(text, at.key) : null
          // A line gone or unchanged: the write patches it as it is. Without item hashes it is read.
          if (!item || lines === null || (base[w.path].lines !== undefined && lines === base[w.path].lines)) continue
          reads.push({ path: w.path, project: base[w.path].project, text: listItemFile(item) })
        } else {
          const parsed = parseTodoFile(text, baseName(w.path))
          if (typeof parsed === 'string' || (parsed.id && parsed.id !== w.todo.id) || fileHash(parsed) === base[w.path].hash) continue
          reads.push({ path: w.path, project: base[w.path].project, text })
        }
      } catch (error) {
        orca.log(`Could not read ${w.path}: ${message(error)}`)
      }
    }
    if (reads.length) {
      const now = Date.now()
      // The file wins: it changed outside since Kanso read it, whatever its `updated` says.
      const merged = mergeFiles(current, reads, [], base, now, newId, new Set(), new Set(), new Set(), new Set(reads.map((r) => r.path)))
      base = merged.synced
      // A list item's lines are as its list has them now.
      for (const read of reads) {
        const at = splitListPath(read.path)
        const text = at ? texts.get(at.file) : undefined
        const lines = at && text ? itemHash(text, at.key) : null
        if (at && lines !== null) base[read.path] = { ...base[read.path], lines }
      }
      next = { ...base }
      const readAt = new Map(reads.map((r) => [r.path, r]))
      /** Each read to-do as Kanso's edits leave it, with the fields the file changed too (a conflict). */
      const ready = new Map<string, { w: FileWrite; todo: Todo; clash: EditField[] }>()
      for (const w of plan.write) {
        if (!readAt.has(w.path)) continue
        const rec = base[w.path]
        const local = merged.todos.find((t) => t.id === rec?.id)
        if (!rec || !local) continue
        const { todo, clash } = reapplyEdits(merged.todos, local, w.todo, now)
        ready.set(local.id, { w, todo, clash })
        edited.delete(local.id)
        if (clash.length) conflicts[local.id] = { file: w.path, mine: w.todo, at: conflicts[local.id]?.at ?? now, fields: clash }
        else delete conflicts[local.id]
      }
      // Stored before the write, so the next pass sees the to-do and its file agree.
      current = await save(merged.todos.map((t) => ready.get(t.id)?.todo ?? t))
      for (const todo of current) {
        const r = ready.get(todo.id)
        if (!r) continue
        const view: FileTodoView = fileView(current, todo)
        const file = viewAt(r.w.path, view)
        // Written now, so no `kept`; a list item's `lines` are set by the patch.
        const { kept: _kept, lines: _lines, ...rest } = base[r.w.path]
        prepared.set(r.w.path, {
          path: r.w.path,
          todo: view,
          text: splitListPath(r.w.path) ? '' : serializeTodo({ ...file, extra: rest.extra }),
          record: { ...rest, id: view.id, hash: fileHash(file), project: rest.project }
        })
      }
    }
    /** List items to write and remove, by list file. */
    const items = new Map<string, { writes: FileWrite[]; removes: string[] }>()
    const itemsOf = (file: string): { writes: FileWrite[]; removes: string[] } => {
      const group = items.get(file) ?? { writes: [], removes: [] }
      items.set(file, group)
      return group
    }
    for (const planned of plan.write) {
      const done = prepared.get(planned.path)
      const w = done ?? planned
      const at = splitListPath(w.path)
      if (at) {
        itemsOf(at.file).writes.push(w)
        continue
      }
      try {
        if (!done) {
          const existing = await readText(w.path)
          const refusal = writeRefusal(existing, w.todo, base[w.path])
          // A file Kanso synced that is missing is never recreated: the next read decides.
          if (refusal === 'gone') continue
          if (refusal && !(refusal === 'changed' && forced.has(w.todo.id))) {
            const parsed = refusal === 'unparseable' && existing !== null ? parseTodoFile(existing, baseName(w.path)) : null
            if (typeof parsed === 'string') {
              refused.set(w.record.project, [...(refused.get(w.record.project) ?? []), { file: baseName(w.path), error: parsed, level: 'error' }])
            }
            if (refusal === 'changed') conflicts[w.todo.id] = conflictOf(w, conflicts[w.todo.id])
            continue
          }
        }
        await writeOwn(w.path, w.text)
        edited.delete(w.todo.id)
        next[w.path] = w.record
        written++
      } catch (error) {
        orca.log(`Could not write ${w.path}: ${message(error)}`)
      }
    }
    for (const path of plan.remove) {
      const at = splitListPath(path)
      if (at) {
        itemsOf(at.file).removes.push(path)
        continue
      }
      try {
        await removeFile(path)
        known.delete(path)
        delete next[path]
      } catch (error) {
        orca.log(`Could not delete ${path}: ${message(error)}`)
      }
    }
    /** List files written, with the text written: their problems are taken again from it. */
    const wrote = new Map<string, string>()
    for (const [file, group] of items) {
      try {
        written += await writeList(file, group.writes, group.removes, base, next, conflicts, wrote)
      } catch (error) {
        orca.log(`Could not write ${file}: ${message(error)}`)
      }
    }
    await orca.storage.set(FILES_KEY, next)
    for (const id of Object.keys(conflicts)) if (!current.some((t) => t.id === id)) delete conflicts[id]
    if (JSON.stringify(conflicts) !== JSON.stringify(stored)) await orca.storage.set(CONFLICTS_KEY, conflicts)
    for (const id of edited.keys()) if (!current.some((t) => t.id === id)) edited.delete(id)

    const before = await loadStatus()
    const imported = await loadImported()
    const status: FolderStatuses = {}
    const at = Date.now()
    for (const p of await loadProjects()) {
      if (!isConnected(p)) continue
      const key = p.name.toLowerCase()
      const prev = before[key]
      if (only !== undefined && key !== only) {
        if (prev) status[key] = prev
        continue
      }
      const folder = map.get(key)
      let problems = [...(read.get(key) ?? prev?.problems ?? [])]
      for (const r of refused.get(key) ?? []) if (!problems.some((q) => q.file === r.file)) problems.push(r)
      for (const [file, text] of wrote) if (folder && inDir(file, folder.dir)) problems = withListProblems(problems, file, text, current)
      const imports = folder ? await importsOf(folder, imported).catch(() => []) : []
      status[key] = {
        state: !folder ? 'no-repo' : gone.has(key) ? 'no-folder' : 'ok',
        files: folder ? Object.entries(next).filter(([path, rec]) => rec.project === key && inDir(path, folder.dir)).length : (prev?.files ?? 0),
        problems,
        ...(imports.length ? { imports } : {}),
        at
      }
    }
    await orca.storage.set(FOLDER_STATUS_KEY, status)
    return written
  }

  /**
   * Writes the address Kanso gave each list item read without one into its line (the only write to a list without an
   * edit) and keys its record by it. A list changed since it was read waits for the next read. True when any changed.
   */
  const addressLists = async (lists: Map<string, ListRead>, todos: readonly Todo[], synced: Synced): Promise<boolean> => {
    let changed = false
    for (const [file, list] of lists) {
      const changes = list.items.flatMap((item) => {
        const rec = item.ref ? undefined : synced[listPath(file, item.key)]
        const ref = rec && todos.find((t) => t.id === rec.id)?.ref
        return ref ? [{ kind: 'address' as const, key: item.key, ref }] : []
      })
      if (!changes.length) continue
      try {
        if ((await readText(file)) !== list.text) continue
        const text = patchList(list.text, changes)
        await writeOwn(file, text)
        for (const c of changes) {
          synced[listPath(file, c.ref)] = synced[listPath(file, c.key)]
          delete synced[listPath(file, c.key)]
        }
        lists.set(file, { ...list, text, items: parseList(text).items })
        changed = true
      } catch (error) {
        orca.log(`Could not write the addresses into ${file}: ${message(error)}`)
      }
    }
    return changed
  }

  /**
   * Reads the connected folders in `map` (or `only` one) into the list, the files winning where they changed, then
   * writes back; `created`: files Kanso just wrote. A list file's items are read as files at `listPath`; those without an
   * address get theirs written in, then the lists are read again so sub-issues find their parents. A to-do whose address
   * is on a list line that does not read stays as it was; so do all of a list that does not read as a whole, or that is
   * no longer a list.
   */
  const readFolders = async (map: Folders, only?: string, created?: ReadonlySet<string>): Promise<{ summary: RefreshSummary; written: number }> => {
    const plain: { path: string; project: string; text: string }[] = []
    const lists = new Map<string, ListRead>()
    const before = await loadSynced()
    /** Files read as lists before: they hold item records. */
    const wereLists = new Set(Object.keys(before).flatMap((path) => splitListPath(path)?.file ?? []))
    /** List files whose missing items all stay. */
    const held = new Set<string>()
    /** Items whose address is on a line that does not read: they stay. */
    const protect = new Set<string>()
    const dirs: string[] = []
    const errors: RefreshSummary['errors'] = []
    /** Problems of files that are not read as lists, and of lists' lines; `file` absolute until the status takes them. */
    const problems: Problems = []
    /** The repo config's problems, already relative to the repo. */
    const configProblems = new Map<string, Problems>()
    let refs = await loadRefs()
    let refsChanged = false
    for (const [key, folder] of map) {
      if (only !== undefined && key !== only) continue
      const root = folder.root.replace(/[\\/]+$/, '')
      const text = await readText(`${root}/${CONFIG_FILE}`).catch(() => null)
      if (text !== null) {
        const config = parseConfig(text)
        if ('error' in config) configProblems.set(key, [{ file: CONFIG_FILE, error: config.error, level: 'error' }])
        else if (config.prefix) {
          const applied = setPrefix(refs, folder.name, config.prefix)
          if ('error' in applied) configProblems.set(key, [{ file: CONFIG_FILE, error: applied.error, level: 'error' }])
          else if (applied !== refs) {
            refs = applied
            refsChanged = true
          }
        }
      }
      try {
        const names = await listFolder(folder.dir)
        // A missing folder is skipped, never read as every file deleted.
        if (names === null) continue
        const read = new Set<string>()
        for (const name of names) {
          if (isSkippedFile(name)) continue
          const path = `${folder.dir}/${name}`
          // Stamped before reading: a change during the read shows as another stamp.
          const stamp = await fileStamp(path)
          const text = await readText(path)
          if (text === null) continue
          read.add(path)
          if (stamp) known.set(path, stamp.sig)
          if (!isListFile(text) && wereLists.has(path)) {
            // Not read as one to-do: its items stay until it is a list again.
            held.add(path)
            problems.push({ file: path, error: 'no longer a list file', level: 'error', line: 1 })
            continue
          }
          if (!isListFile(text)) {
            plain.push({ path, project: folder.name, text })
            continue
          }
          const parsed = parseList(text)
          lists.set(path, { project: folder.name, text, items: parsed.items })
          for (const e of parsed.errors) {
            if (e.level === 'error') errors.push({ file: path, error: `line ${e.line}: ${e.error}` })
            if (e.level === 'error' && e.ref) protect.add(listPath(path, e.ref))
          }
          if (!parsed.items.length && parsed.errors.some((e) => e.level === 'error' && !e.ref)) held.add(path)
        }
        for (const path of known.keys()) if (inDir(path, folder.dir) && !read.has(path)) known.delete(path)
        dirs.push(folder.dir)
      } catch (error) {
        errors.push({ file: folder.dir, error: message(error) })
      }
    }
    if (refsChanged) await orca.storage.set(REFS_KEY, refs)
    const files = (): { path: string; project: string; text: string }[] => [
      ...plain,
      ...[...lists].flatMap(([file, list]) => list.items.map((item) => ({ path: listPath(file, item.key), project: list.project, text: listItemFile(item) })))
    ]
    const now = Date.now()
    const loaded = await load()
    const merged = mergeFiles(loaded, files(), dirs, before, now, newId, created, held, protect)
    let todos = await save(merged.todos)
    let synced = merged.synced
    let found = merged.summary.errors
    if (await addressLists(lists, todos, synced)) {
      const again = mergeFiles(todos, files(), dirs, synced, now, newId, created, held, protect)
      todos = await save(again.todos)
      synced = again.synced
      found = again.summary.errors
    }
    // A to-do the files changed keeps the fields edited in Kanso that the file did not change too: the file wins only
    // where both changed the same field, with a conflict. The write below then lands the kept fields.
    const was = new Map(loaded.map((t) => [t.id, t]))
    const changed = todos.filter((t) => {
      const prev = was.get(t.id)
      return prev !== undefined && edited.has(t.id) && changedFields(prev, t).length > 0
    })
    if (changed.length) {
      const now = Date.now()
      const stored = await loadConflicts()
      const conflicts = { ...stored }
      const reapplied = new Map<string, Todo>()
      for (const t of changed) {
        const prev = was.get(t.id)
        if (!prev) continue
        const mine = fileView(todos, prev)
        const { todo, clash } = reapplyEdits(todos, t, mine, now)
        reapplied.set(t.id, todo)
        edited.delete(t.id)
        const file = Object.keys(synced).find((p) => synced[p].id === t.id)
        if (!file) continue
        if (clash.length) conflicts[t.id] = { file, mine, at: conflicts[t.id]?.at ?? now, fields: clash }
        else delete conflicts[t.id]
      }
      todos = await save(todos.map((t) => reapplied.get(t.id) ?? t))
      if (JSON.stringify(conflicts) !== JSON.stringify(stored)) await orca.storage.set(CONFLICTS_KEY, conflicts)
    }
    // Not read: the folders', list lines', and files that are no longer lists (the only problems so far).
    const notRead: RefreshSummary['errors'] = [...errors, ...problems.map((p) => ({ file: p.file, error: `line ${p.line}: ${p.error}` }))]
    for (const [file, list] of lists) {
      for (const item of list.items) {
        const path = listPath(file, item.key)
        const lines = itemHash(list.text, item.key)
        if (synced[path] && lines !== null) synced[path] = { ...synced[path], lines }
      }
      // From the text as it is now: with the addresses Kanso just wrote in.
      problems.push(...listProblems(file, list.text, todos))
    }
    // A list item's problem is its list's (above); a parent no to-do has is a warning there: the item reads without it.
    for (const e of found) {
      if (!lists.has(e.file)) problems.push({ file: e.file, error: e.error, level: 'error', ...(e.tasks ? { tasks: e.tasks } : {}) })
      if (!lists.has(e.file) || !/^\S+: parent \S+: no to-do has that address$/.test(e.error)) notRead.push(e)
    }
    const byProject = new Map<string, Problems>()
    for (const [key, folder] of map) {
      if (!dirs.includes(folder.dir)) continue
      byProject.set(key, problems.filter((p) => inDir(p.file, folder.dir)).map((p) => ({ ...p, file: baseName(p.file) })))
    }
    for (const [key] of map) byProject.set(key, [...(byProject.get(key) ?? []), ...(configProblems.get(key) ?? [])])
    const written = await writeFiles(todos, synced, map, byProject, only)
    return { summary: { ...merged.summary, errors: notRead }, written }
  }

  let pollError = ''
  /** Reads each connected folder with files changed outside once they have been still for STABLE_MS; how soon a settling file needs another look (Infinity: none), null when nothing is connected. Runs inside `serial`. */
  const poll = async (): Promise<number | null> => {
    const projects = await loadProjects()
    if (!projects.some(isConnected)) return null
    const map = resolveFolders(projects, await checkouts())
    const now = Date.now()
    let next = Infinity
    let failed = ''
    for (const [key, folder] of map) {
      try {
        const names = await listFolder(folder.dir)
        if (names === null) continue
        const changes: { path: string; sig: string; mtime: number }[] = []
        const present = new Set<string>()
        for (const name of names) {
          if (isSkippedFile(name)) continue
          const path = `${folder.dir}/${name}`
          const stamp = await fileStamp(path)
          if (!stamp) continue
          present.add(path)
          if (known.get(path) !== stamp.sig) changes.push({ path, ...stamp })
          else settling.delete(path)
        }
        for (const path of known.keys()) if (inDir(path, folder.dir) && !present.has(path)) changes.push({ path, sig: 'gone', mtime: now })
        if (!changes.length) continue
        poller.wake()
        // Still since its mtime, or since the poller first saw it as it is: a file being written is not read half done.
        let wait = 0
        for (const c of changes) {
          const seen = settling.get(c.path)
          const since = seen?.sig === c.sig ? seen.at : now
          settling.set(c.path, { sig: c.sig, at: since })
          wait = Math.max(wait, Math.min(since, c.mtime) + STABLE_MS - now)
        }
        if (wait > 0) {
          next = Math.min(next, wait)
          continue
        }
        for (const c of changes) settling.delete(c.path)
        // Pending edits land first: one over an outside change becomes a conflict instead of being lost.
        await flush()
        await readFolders(map, key)
      } catch (error) {
        failed = `${folder.dir}: ${message(error)}`
      }
    }
    if (failed && failed !== pollError) orca.log(`Could not read a connected folder: ${failed}`)
    pollError = failed
    return next
  }

  /** Looks at the connected folders until none is connected. */
  const poller = pollPacer(
    // A client's folders are on the hub.
    () => (client ? Promise.resolve(null) : serial(poll)),
    (error) => {
      const failed = message(error)
      if (failed !== pollError) orca.log(`Could not look at the connected folders: ${failed}`)
      pollError = failed
    }
  )
  stopPoll = poller.stop

  /** One write pass over every connected folder; runs inside `serial`. */
  const writePass = async (): Promise<void> => {
    if (client) return
    await migrate()
    const projects = await loadProjects()
    if (!projects.some(isConnected)) return
    await writeFiles(await load(), await loadSynced(), resolveFolders(projects, await checkouts()))
  }

  const syncFiles = (): Promise<void> =>
    serial(writePass).catch((error: unknown) => orca.log(`Could not write the to-do files: ${message(error)}`))

  let filesTimer: number | undefined
  function scheduleFiles(): void {
    clearTimeout(filesTimer)
    filesTimer = setTimeout(() => {
      filesTimer = undefined
      void syncFiles()
    }, FILES_DEBOUNCE_MS)
  }
  stopFiles = async () => {
    if (filesTimer === undefined) return
    clearTimeout(filesTimer)
    filesTimer = undefined
    await syncFiles()
  }
  /** Writes pending changes now, inside `serial`, so they land before a folder changes. */
  const flush = async (): Promise<void> => {
    if (filesTimer === undefined) return
    clearTimeout(filesTimer)
    filesTimer = undefined
    await writePass().catch((error: unknown) => orca.log(`Could not write the to-do files: ${message(error)}`))
  }

  /** Its synced path when its project is connected: the one it was synced as (a list item's `file#key`), else the `<REF>.md` it gets. */
  const syncedPathOf = async (todo: Todo): Promise<string | undefined> => {
    const project = todo.project && todo.ref ? findProject(await loadProjects(), todo.project) : undefined
    if (!project || !isConnected(project)) return undefined
    const folder = resolveFolders([project], await checkouts().catch(() => [])).get(project.name.toLowerCase())
    return folder ? (pathOf(await loadSynced(), todo.id, folder.dir) ?? todoPath(folder.dir, todo.ref)) : undefined
  }

  /** Its file: a list item's is its list file. */
  const fileOf = async (todo: Todo): Promise<string | undefined> => {
    const path = await syncedPathOf(todo)
    return path && (splitListPath(path)?.file ?? path)
  }

  /** Reads every connected folder, or only `project`'s, into the list. */
  const refreshFiles = (project?: string): Promise<{ summary: RefreshSummary; map: Folders }> =>
    serial(async () => {
      await migrate()
      const projects = await loadProjects()
      if (!projects.some(isConnected)) throw invalid('No project is connected to a folder: connect one in Manage projects')
      const target = project === undefined ? undefined : findProject(projects, project)
      if (project !== undefined && !target) throw invalid(`no project named ${project}; see projects.list`)
      if (target && !isConnected(target)) throw invalid(`${target.name} is not connected to a folder`)
      const map = resolveFolders(projects, await checkouts())
      const { summary } = await readFolders(map, target?.name.toLowerCase())
      return { summary, map }
    })

  // `project` reads only that project's folder.
  handle('todos.refresh', async (input) => {
    const { project } = fields(input)
    const name = typeof project === 'string' ? project.trim() : undefined
    if (project !== undefined && !name) throw invalid('project must be a project name from projects.list')
    return (await refreshFiles(name)).summary
  })
  orca.commands.register('kanso.refresh', async () => {
    if (client) {
      await client.request('todos.refresh', {}, true)
      return `Private Todo: folders read on ${client.hub.label}`
    }
    poller.wake()
    const { summary, map } = await refreshFiles()
    const { added, updated, removed, errors } = summary
    const groups = new Map<string, string[]>()
    for (const e of errors) {
      const folder = [...map.values()].find((f) => e.file === f.dir || inDir(e.file, f.dir))
      const name = folder?.name ?? 'other'
      groups.set(name, [...(groups.get(name) ?? []), `${folder ? baseName(e.file) : e.file} (${e.error})`])
    }
    const failed = errors.length ? `; ${errors.length} file(s) not read: ${[...groups].map(([name, list]) => `${name}: ${list.join(', ')}`).join('; ')}` : ''
    return `Private Todo: ${added} added, ${updated} updated, ${removed} removed${failed}`
  })

  // Writes one new .md per task of a listed todo.txt into the project's folder, never touching the .txt, then reads the folder.
  handle('projects.importTodoTxt', (input) =>
    serial(async () => {
      await migrate()
      const projects = await loadProjects()
      const project = projectIn(projects, input)
      if (!isConnected(project)) throw invalid(`${project.name} is not connected to a folder`)
      const { file } = fields(input)
      if (typeof file !== 'string' || !file.trim()) throw invalid('file must be a todo.txt from the project status imports')
      const key = project.name.toLowerCase()
      const map = resolveFolders(projects, await checkouts())
      const folder = map.get(key)
      if (!folder) throw invalid(`${project.repo} is not open on this computer in Orca`)
      const imported = await loadImported()
      if (!(await importsOf(folder, imported)).some((i) => i.file === file.trim())) throw invalid(`${file.trim()} is not a todo.txt to import; see projects.list`)
      await flush()
      const path = `${folder.root.replace(/[\\/]+$/, '')}/${file.trim()}`
      const text = (await readText(path)) ?? ''
      const allDone = /(^|\/)done\.txt$/i.test(path)
      const taken = new Set((await readdir(folder.dir).catch(() => [])).map((n) => n.toLowerCase()))
      const now = Date.now()
      const created = new Set<string>()
      for (const task of parseTodoTxt(text)) {
        const base = kebabName(task.title)
        let name = `${base}.md`
        for (let n = 2; taken.has(name); n++) name = `${base}-${n}.md`
        taken.add(name)
        const done = allDone || task.status === 'done'
        const todo = {
          ...task,
          id: '',
          ref: '',
          status: done ? ('done' as const) : task.status,
          description: '',
          notes: `Source: ${file.trim()}`,
          createdAt: task.createdAt || now,
          updatedAt: now,
          doneAt: done ? (task.doneAt ?? now) : null
        }
        await ensureFile(`${folder.dir}/${name}`, serializeTodo(todo))
        created.add(`${folder.dir}/${name}`)
      }
      await orca.storage.set(IMPORTED_KEY, { ...imported, [path]: textHash(text) })
      const { summary, written } = await readFolders(map, key, created)
      return { project: (await infos([project], await load()))[0], read: summary, written }
    })
  )

  // Takes a to-do out of its list file into `<REF>.md` with the same fields; refused for a to-do not in a list.
  handle('todos.moveToFile', (input) => {
    const id = idOf(input)
    return serial(async () => {
      await flush()
      const todos = await load()
      const todo = todos.find((t) => t.id === id)
      if (!todo) throw invalid(`no to-do with id ${id}`)
      const synced = await loadSynced()
      const path = Object.keys(synced).find((p) => synced[p].id === id && splitListPath(p) !== null)
      const at = path === undefined ? null : splitListPath(path)
      if (path === undefined || !at) throw invalid(`${todo.ref} is not in a list file`)
      const rec = synced[path]
      const text = await readText(at.file)
      const lines = text === null ? null : itemHash(text, at.key)
      if (text === null || lines === null || (rec.lines !== undefined && lines !== rec.lines)) {
        throw invalid(`${todo.ref} changed in ${baseName(at.file)} since it was read; Refresh first`)
      }
      const dir = at.file.slice(0, at.file.lastIndexOf('/'))
      // Any case: on Windows and macOS `gen-2.md` and `GEN-2.md` are one file.
      const taken = new Set([...((await listMarkdown(dir)) ?? []).map((name) => `${dir}/${name}`), ...Object.keys(synced)].map((p) => p.toLowerCase()))
      const base = todoPath(dir, todo.ref).slice(0, -3)
      let file = `${base}.md`
      for (let n = 2; taken.has(file.toLowerCase()); n++) file = `${base}-${n}.md`
      const view = fileView(todos, todo)
      await writeOwn(file, serializeTodo({ ...view, extra: rec.extra }))
      const patched = patchList(text, [{ kind: 'remove', key: at.key }])
      await writeOwn(at.file, patched)
      const next = { ...synced }
      delete next[path]
      relines(next, at.file, text, patched)
      const { lines: _lines, kept: _kept, ...record } = rec
      next[file] = { ...record, hash: fileHash(view) }
      await orca.storage.set(FILES_KEY, next)
      const status = await loadStatus()
      if (status[rec.project]) {
        status[rec.project] = { ...status[rec.project], problems: withListProblems(status[rec.project].problems, at.file, patched, todos) }
        await orca.storage.set(FOLDER_STATUS_KEY, status)
      }
      return { file }
    })
  })

  // Opts a file the project status reports as holding tasks in as a list file (`kanso: list` in its front matter), then reads the folder.
  handle('projects.makeList', (input) =>
    serial(async () => {
      await migrate()
      const projects = await loadProjects()
      const project = projectIn(projects, input)
      if (!isConnected(project)) throw invalid(`${project.name} is not connected to a folder`)
      const { file } = fields(input)
      if (typeof file !== 'string' || !file.trim()) throw invalid('file must be a file the project status reports as holding tasks')
      const name = file.trim()
      const key = project.name.toLowerCase()
      if (!(await loadStatus())[key]?.problems.some((p) => p.file === name && p.tasks)) {
        throw invalid(`${name} is not a file holding tasks; see projects.list`)
      }
      const map = resolveFolders(projects, await checkouts())
      const folder = map.get(key)
      if (!folder) throw invalid(`${project.repo} is not open on this computer in Orca`)
      await flush()
      const path = `${folder.dir}/${name}`
      const text = await readText(path)
      if (text === null) throw invalid(`${name} is gone from ${project.folder}; Refresh first`)
      if (!isListFile(text)) await writeOwn(path, markList(text))
      const { summary, written } = await readFolders(map, key)
      return { project: (await infos([project], await load()))[0], read: summary, written }
    })
  )

  // `ref` such as "WEB-12" (any case) or `id`; `file` is its path when its project is connected to a folder, a list item's list file with `list: true`.
  handle('todos.get', async (input) => {
    const { ref, id } = fields(input)
    if (typeof ref !== 'string' && typeof id !== 'string') throw invalid('pass ref (such as "WEB-12") or id')
    const todos = await load()
    const todo = typeof ref === 'string' ? findByRef(todos, ref) : todos.find((t) => t.id === id)
    if (!todo) throw invalid(typeof ref === 'string' ? `no to-do with ref ${ref}` : `no to-do with id ${id}`)
    const path = await syncedPathOf(todo)
    const list = path === undefined ? null : splitListPath(path)
    const parent = parentOf(todos, todo)
    const family = {
      parent: parent ? { id: parent.id, ref: parent.ref, title: parent.title } : null,
      children: childrenOf(todos, todo.id).map((c) => ({ id: c.id, ref: c.ref, title: c.title, status: c.status }))
    }
    return path ? { ...todo, ...family, file: list?.file ?? path, ...(list ? { list: true } : {}) } : { ...todo, ...family }
  })

  type Running = {
    terminalId: string
    agent: string | null
    title: string | null
    state: AgentState
    workspaceId: string
    workspace: string
    branch: string | null
    sessionId: string | null
  }
  /** Agents with a terminal in every workspace; a workspace that cannot be listed is skipped. */
  const runningAgents = async (): Promise<Running[]> => {
    const found = await Promise.all(
      (await workspaces()).map(async (w) => {
        const { agents } = await orca.host.call('agents.list', { workspaceId: w.id }).catch(() => ({ agents: [] }))
        return agents.flatMap((a): Running[] =>
          a.terminalId
            ? [{ terminalId: a.terminalId, agent: a.agent, title: a.title, state: a.state, workspaceId: w.id, workspace: w.name, branch: w.branch, sessionId: a.sessionId ?? null }]
            : []
        )
      })
    )
    return found.flat()
  }

  handle('agents.running', async () => {
    const own = (await runningAgents()).map(({ sessionId: _, ...agent }) => agent)
    return [...(await hubList('agents.running', null)), ...own] as JsonValue
  })

  /** Pastes `text` into the agent's terminal and submits it; Orca types only into the focused workspace's terminals, so another workspace's agent is shown first. */
  const pasteInto = async (agent: Running, text: string, what: string): Promise<void> => {
    const context = await orca.host.call('workspace.readContext').catch(() => null)
    if (!context?.terminals.some((t) => t.id === agent.terminalId)) {
      await orca.host.call('terminal.focus', { terminalId: agent.terminalId }).catch(() => undefined)
    }
    // sendText takes at most 4096 characters: the one paste goes in chunks, submitted with the last.
    for (let start = 0; start < text.length; ) {
      let end = Math.min(start + PASTE_CHUNK, text.length)
      if (end < text.length && /[\ud800-\udbff]/.test(text[end - 1])) end--
      const { accepted } = await host(
        `send ${what} to ${agent.agent ?? 'the agent'} in ${agent.workspace}`,
        orca.host.call('terminal.sendText', { terminalId: agent.terminalId, text: text.slice(start, end), enter: end === text.length })
      )
      if (!accepted) throw Object.assign(new Error(`The terminal in ${agent.workspace} did not take the text`), { code: 'action_failed' })
      start = end
    }
  }

  const agentIn = async (terminalId: string): Promise<Running> => {
    const agent = (await runningAgents()).find((a) => a.terminalId === terminalId)
    if (!agent) throw invalid(`no agent runs in terminal ${terminalId}; pick one from agents.running`)
    return agent
  }

  // Pastes the hand-off into an agent already running in a terminal, submits it, then links that session.
  handle('todos.send', async (input) => {
    const id = idOf(input)
    const terminalId = textOf(input, 'terminalId', 'a terminal id from agents.running')
    const todo = await todoOf(id)
    if (client && !(await runningAgents()).some((a) => a.terminalId === terminalId)) return client.request('todos.send', { id, terminalId }, true)
    const agent = await agentIn(terminalId)
    await pasteInto(agent, asPaste(handoffText(todo, await fileOf(todo), await load())), 'the to-do')
    return link(id, {
      workspaceId: agent.workspaceId,
      workspace: agent.workspace,
      branch: agent.branch,
      agent: agent.agent,
      terminalId,
      sessionId: agent.sessionId,
      state: 'working'
    })
  })

  // Pastes a brief for converting the connected folder's files that do not parse into an agent already running in a terminal.
  handle('projects.convert', async (input) => {
    const project = projectIn(await loadProjects(), input)
    const terminalId = textOf(input, 'terminalId', 'a terminal id from agents.running')
    if (!isConnected(project)) throw invalid(`${project.name} is not connected to a folder`)
    const files = ((await loadStatus())[project.name.toLowerCase()]?.problems ?? []).flatMap((p) =>
      p.level === 'error' ? [{ file: p.file, error: p.line ? `line ${p.line}: ${p.error}` : p.error }] : []
    )
    if (!files.length) throw invalid(`${project.folder} has no files that need converting`)
    const agent = await agentIn(terminalId)
    const brief = convertBrief({ repo: project.repo, folder: project.folder, project: project.name, files })
    await pasteInto(agent, asPaste(brief), 'the conversion brief')
    return { sent: true, files: files.length }
  })

  // Connects the folder like projects.connect, then pastes a brief for gathering the repo's existing to-do lists into an agent already running in a terminal.
  handle('projects.setup', async (input) => {
    const terminalId = textOf(input, 'terminalId', 'a terminal id from agents.running')
    const agent = await agentIn(terminalId)
    const { project, read, written } = await connect(input)
    const brief = setupBrief({ repo: project.repo ?? '', folder: project.folder ?? TODO_DIR, project: project.name })
    await pasteInto(agent, asPaste(brief), 'the setup brief')
    return { project, read, written, sent: true }
  })

  /** Opens `file` (absolute) in an editor tab of the local checkout that holds it; `project` names it in a refusal. */
  const openInEditor = async (file: string, project: string | null): Promise<{ opened: true }> => {
    const { workspaces: rows } = await host('list workspaces', orca.host.call('workspace.list'))
    const w = rows
      .map((r) => ({ id: r.id, root: r.path.replace(/[\\/]+$/, ''), local: r.hostId === null || r.hostId === 'local' }))
      .find((r) => r.local && file.startsWith(`${r.root}/`))
    if (!w) throw invalid(`the repo of ${project} is not open on this computer in Orca`)
    await host('open the file', orca.host.call('editor.open', { workspaceId: w.id, path: file.slice(w.root.length + 1) }))
    return { opened: true }
  }

  // Opens a to-do's file in an editor tab of the checkout that holds it.
  handle('todos.openFile', async (input) => {
    const todo = await todoOf(idOf(input))
    const file = await fileOf(todo)
    if (!file) throw invalid('this to-do has no file: its project is not connected to a folder')
    return openInEditor(file, todo.project)
  })

  // Opens a file of a connected folder (`file` relative to it, as problems name it) in an editor tab.
  handle('files.open', async (input) => {
    const { project: name, file } = fields(input)
    if (typeof name !== 'string' || !name.trim()) throw invalid('project must be a project name from projects.list')
    if (typeof file !== 'string' || !file.trim() || /^[\\/]/.test(file.trim()) || file.split(/[\\/]/).includes('..')) {
      throw invalid('file must be a file in the project folder, such as todo-list.md')
    }
    const project = findProject(await loadProjects(), name)
    if (!project) throw invalid(`no project named ${name.trim()}; see projects.list`)
    if (!isConnected(project)) throw invalid(`${project.name} is not connected to a folder`)
    const folder = resolveFolders([project], await checkouts()).get(project.name.toLowerCase())
    if (!folder) throw invalid(`${project.repo} is not open on this computer in Orca`)
    const path = `${folder.dir}/${file.trim()}`
    if ((await fileStamp(path)) === null) throw invalid(`${file.trim()} is not in ${project.folder}`)
    return openInEditor(path, project.name)
  })

  // A Kanso edit a changed file kept from being written: `mine` applies the fields it changed over the file's version and writes them, `file` keeps the file's version.
  handle('todos.resolveConflict', (input) => {
    const id = idOf(input)
    const { use } = fields(input)
    if (use !== 'mine' && use !== 'file') throw invalid('use must be "mine" or "file"')
    return serial(async () => {
      const conflicts = await loadConflicts()
      const conflict = conflicts[id]
      if (!conflict) throw invalid(`to-do ${id} has no conflict`)
      const todo = (await load()).find((t) => t.id === id)
      if (!todo) throw invalid(`no to-do with id ${id}`)
      delete conflicts[id]
      await orca.storage.set(CONFLICTS_KEY, conflicts)
      if (use === 'file') return todo
      // The file's version first, when not read yet: the fields the edit did not change stay as the file has them.
      const map = resolveFolders(await loadProjects(), await checkouts())
      const file = splitListPath(conflict.file)?.file ?? conflict.file
      const owner = [...map].find(([, folder]) => inDir(file, folder.dir))
      if (owner) await readFolders(map, owner[0])
      const todos = await load()
      if (!todos.some((t) => t.id === id)) throw invalid(`${todo.ref} is gone from ${baseName(file)}`)
      const saved = await save(todos.map((t) => (t.id === id ? applyMine(t, conflict.mine, Date.now(), conflict.fields) : t)))
      forced.add(id)
      try {
        await flush()
      } finally {
        forced.delete(id)
      }
      return saved.find((t) => t.id === id)
    })
  })

  // Gives existing to-dos their refs, oldest first, and every project they name a record (the colour it showed); then connects folders from the old setting.
  serial(async () => {
    await joined
    if (client) return
    const todos = await load()
    const synced = syncProjects(todos, await loadProjects())
    if (todos.some((t) => !t.ref) || synced.respelled) await save(todos)
    else if (synced.added) await orca.storage.set(PROJECTS_KEY, synced.projects)
  }).catch((error: unknown) => orca.log(`Could not give the to-dos their refs and projects: ${message(error)}`))
  serial(async () => {
    if (!client) await migrate()
  }).catch((error: unknown) => orca.log(`Could not connect the folders of file storage yet: ${message(error)}`))
  serial(async () => {
    if (!client && (await loadProjects()).some(isConnected)) poller.start()
  }).catch((error: unknown) => orca.log(`Could not look at the connected folders: ${message(error)}`))

  const loadNotes = (): Promise<Note[]> => readNotes(orca.storage)
  const changeNotes = <T>(fn: (notes: Note[]) => { notes: Note[]; result: T }): Promise<T> =>
    serial(async () => {
      const { notes, result } = fn(await loadNotes())
      await writeChunked(orca.storage, NOTES_KEY, notes)
      return result
    })
  const noteId = (input: unknown): string => {
    const id = fields(input).id
    if (typeof id !== 'string' || !id) throw invalid('id must be a note id from notes.list')
    return id
  }
  const noteText = (input: unknown, name: 'title' | 'body', required: boolean): string | undefined => {
    const value = fields(input)[name]
    if (value === undefined && !required) return undefined
    if (typeof value !== 'string') throw invalid(`${name} must be a string${name === 'body' ? ' of markdown' : ''}`)
    if (value.length > NOTE_MAX) throw invalid(`${name} must be under ${NOTE_MAX} characters`)
    return value
  }

  // Newest first.
  handle('notes.list', () => loadNotes())

  handle('notes.add', (input) => {
    const body = noteText(input, 'body', true) ?? ''
    const title = noteText(input, 'title', false)
    const { source } = fields(input)
    if (source !== undefined && source !== null && typeof source !== 'string') throw invalid('source must be a file name or null')
    return changeNotes((notes) => {
      const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
      const note = makeNote({ title, body, source: typeof source === 'string' ? source : null }, id, Date.now())
      return { notes: [note, ...notes], result: note }
    })
  })

  handle('notes.update', (input) => {
    const id = noteId(input)
    const title = noteText(input, 'title', false)
    const body = noteText(input, 'body', false)
    return changeNotes((notes) => {
      const current = notes.find((n) => n.id === id)
      if (!current) throw invalid(`no note with id ${id}`)
      const note = updateNote(current, { title, body }, Date.now())
      return { notes: notes.map((n) => (n.id === id ? note : n)), result: note }
    })
  })

  handle('notes.remove', (input) => {
    const id = noteId(input)
    return changeNotes((notes) => {
      if (!notes.some((n) => n.id === id)) throw invalid(`no note with id ${id}`)
      return { notes: notes.filter((n) => n.id !== id), result: { removed: 1 } }
    })
  })

  // Holds until the list differs from what the client has (`boot` and `rev`), or HOLD_MS.
  handle('sync.snapshot', async (input) => (await shared.next(input)) as unknown as JsonValue)
  // A client's agent on one of the to-dos.
  handle('sync.link', (input) => {
    const id = idOf(input)
    const session = parseSessions([{ ...fields(fields(input).session), at: Date.now() }])[0]
    if (!session) throw invalid('session must be an agent session')
    return link(id, session)
  })
  handle('sync.agentEvent', async (input) => {
    const { terminalId, sessionId, state, outcome } = fields(input)
    if (!isAgentState(state)) throw invalid('state must be an agent state')
    const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
    await agentEvent({ terminalId: text(terminalId), sessionId: text(sessionId), state, outcome: text(outcome) })
    return null
  })
  /** Adds what another computer had before it joined; a to-do already here stays as it is, and a taken address gets a new one. */
  handle('sync.import', (input) =>
    serial(async () => {
      const data = fields(input)
      const todos = await load()
      const ids = new Set(todos.map((t) => t.id))
      const refs = new Set(todos.map((t) => t.ref))
      const added = parseTodos(data[STORAGE_KEY]).filter((t) => !ids.has(t.id)).map((t) => (refs.has(t.ref) ? { ...t, ref: '' } : t))
      const projects = await loadProjects()
      const more = parseProjects(data[PROJECTS_KEY]).filter((p) => !findProject(projects, p.name)).map((p) => ({ ...p, repo: null, folder: null }))
      if (added.length || more.length) await save([...todos, ...added], [...projects, ...more])
      const notes = await loadNotes()
      const known = new Set(notes.map((n) => n.id))
      const newNotes = parseNotes(data[NOTES_KEY]).filter((n) => !known.has(n.id))
      if (newNotes.length) await writeChunked(orca.storage, NOTES_KEY, [...newNotes, ...notes])
      return { todos: added.length, notes: newNotes.length }
    })
  )
  // Makes this computer work on `environment`'s list (a name from `orca environment list`); what is here goes there first.
  handle('sync.connect', async (input) => {
    const hub = parseHub(input)
    if (!hub) throw invalid('environment must be the name of a paired Orca server')
    if (client) throw invalid(`already on ${client.hub.label}'s list; sync.disconnect first`)
    const own = await readShared(orca.storage)
    const trial = connectHub(hub, PLUGIN_KEY, { ...orca.storage, get: async () => null, set: async () => undefined, delete: async () => undefined, keys: async () => [] }, () => undefined)
    let moved: JsonValue
    try {
      moved = await trial.request('sync.import', own)
    } finally {
      trial.stop()
    }
    await orca.storage.set(BEFORE_KEY, { [STORAGE_KEY]: own[STORAGE_KEY], [PROJECTS_KEY]: own[PROJECTS_KEY] })
    await orca.storage.set(HUB_KEY, hub)
    join(hub)
    return { hub: hub.label, moved }
  })
  // The copy stays as this computer's own list.
  handle('sync.disconnect', async () => {
    join(null)
    await orca.storage.delete(HUB_KEY)
    await orca.storage.delete(SYNC_STATE_KEY)
    return null
  })

  // Asked once by the panel: a fresh install (no to-dos, no notes) gets the Guide; an upgrade only gets the flag.
  handle('guide.firstRun', () =>
    serial(async () => {
      if ((await orca.storage.get(GUIDE_SEEN_KEY)) === true) return { show: false }
      const show = (await load()).length === 0 && (await loadNotes()).length === 0
      await orca.storage.set(GUIDE_SEEN_KEY, true)
      return { show }
    })
  )

  // The version is the shipped orca-plugin.json's, read once; a failed read is tried again next time.
  let shipped: Promise<string> | null = null
  const version = (): Promise<string> =>
    (shipped ??= readFile(new URL('../orca-plugin.json', import.meta.url), 'utf8').then((text) => {
      const found = manifestVersion(text)
      if (!found) throw new Error('orca-plugin.json has no valid version')
      return found
    })).catch((error: unknown) => {
      shipped = null
      orca.log(`Could not read the version: ${error instanceof Error ? error.message : 'failed'}`)
      throw Object.assign(new Error('Could not read this version of Private Todo.'), { code: 'unavailable' })
    })
  handle('version.get', async () => ({ version: await version() }))

  const refreshStatus = (): void => {
    load()
      .then((todos) => orca.host.call('statusBar.update', { id: STATUS_ITEM, ...statusBarText(todos), visible: true }))
      .catch((error: unknown) => orca.log(`Could not update the status bar item: ${error instanceof Error ? error.message : 'failed'}`))
  }
  orca.storage.onDidChange(({ key }) => {
    if (key === STORAGE_KEY) refreshStatus()
  })
  refreshStatus()
}
