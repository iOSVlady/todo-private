// Projects as records: each to-do names its project; a project also has a colour and may link a repo and connect a folder in it.
import { isDone, isTagColor, PROJECT_MAX, TAG_COLORS, tagColor, type TagColor, type Todo } from './model'
import type { FolderStatus } from './todofile'

export const PROJECTS_KEY = 'projects'

/** `repo`: an Orca workspace's repository, as `workspaces.list` names it; null guesses it from the name. `folder`: repo-relative, `/`-separated; null keeps the project in Kanso only; a folder implies a repo. */
export type Project = { name: string; color: TagColor; repo: string | null; folder: string | null; createdAt: number }
/** `sync`: the connected folder's last status, null when not connected. */
export type ProjectInfo = Project & { open: number; total: number; sync: FolderStatus | null }

export const cleanProjectName = (name: string): string => name.replace(/\s+/g, ' ').trim()

/** The colour a project showed before it was a record: stable, from its name. */
export const defaultProjectColor = (name: string): TagColor => tagColor(name.toLowerCase(), {})

/** Any colour but gray. */
export const randomProjectColor = (random: () => number = Math.random): TagColor =>
  TAG_COLORS[1 + Math.floor(random() * (TAG_COLORS.length - 1))]

export function parseProjects(value: unknown): Project[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  return value.flatMap((item: unknown): Project[] => {
    const r = typeof item === 'object' && item !== null ? (item as Record<string, unknown>) : {}
    const name = typeof r.name === 'string' ? cleanProjectName(r.name).slice(0, PROJECT_MAX) : ''
    if (!name || seen.has(name.toLowerCase())) return []
    seen.add(name.toLowerCase())
    const repo = typeof r.repo === 'string' && r.repo.trim() ? r.repo.trim() : null
    const cleaned = repo ? cleanFolder(r.folder) : null
    const folder = typeof cleaned === 'string' ? cleaned : null
    const createdAt = typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) ? r.createdAt : 0
    return [{ name, color: isTagColor(r.color) ? r.color : defaultProjectColor(name), repo, folder, createdAt }]
  })
}

/** Case-insensitive. */
export const findProject = (projects: readonly Project[], name: string): Project | undefined => {
  const key = cleanProjectName(name).toLowerCase()
  return projects.find((p) => p.name.toLowerCase() === key)
}

/** The cleaned name, or why it cannot be used; `except` is the project being renamed. */
export function checkProjectName(projects: readonly Project[], name: unknown, except?: Project): string | { name: string } {
  if (typeof name !== 'string' || !cleanProjectName(name)) return 'name must be a project name, such as "Web"'
  const clean = cleanProjectName(name)
  if (clean.length > PROJECT_MAX) return `name must be at most ${PROJECT_MAX} characters`
  const other = findProject(projects, clean)
  if (other && other !== except) return `a project named ${other.name} already exists`
  return { name: clean }
}

/**
 * A record for every project a to-do names (the colour it showed, created with its oldest to-do), and each
 * to-do's project spelled as its record. `added`: records were made; `respelled`: to-dos changed.
 */
export function syncProjects(
  todos: readonly Todo[],
  projects: readonly Project[]
): { todos: Todo[]; projects: Project[]; added: boolean; respelled: boolean } {
  const byKey = new Map(projects.map((p) => [p.name.toLowerCase(), p]))
  const made = new Set<Project>()
  for (const t of todos) {
    if (!t.project) continue
    const key = t.project.toLowerCase()
    const record = byKey.get(key)
    if (!record) {
      const created = { name: t.project, color: defaultProjectColor(t.project), repo: null, folder: null, createdAt: t.createdAt }
      byKey.set(key, created)
      made.add(created)
    } else if (made.has(record) && t.createdAt < record.createdAt) record.createdAt = t.createdAt
  }
  let respelled = false
  const next = todos.map((t) => {
    const name = t.project ? byKey.get(t.project.toLowerCase())?.name : undefined
    if (!name || name === t.project) return t
    respelled = true
    return { ...t, project: name }
  })
  return { todos: next, projects: [...projects, ...made], added: made.size > 0, respelled }
}

/** Every project with its open and total to-dos, by name. */
export function projectInfos(projects: readonly Project[], todos: readonly Todo[]): ProjectInfo[] {
  const counts = new Map<string, { open: number; total: number }>()
  for (const t of todos) {
    if (!t.project) continue
    const c = counts.get(t.project.toLowerCase()) ?? { open: 0, total: 0 }
    c.total++
    if (!isDone(t)) c.open++
    counts.set(t.project.toLowerCase(), c)
  }
  return projects
    .map((p) => ({ ...p, ...(counts.get(p.name.toLowerCase()) ?? { open: 0, total: 0 }), sync: null }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** Lower-case project → the repo it links. */
export const projectRepos = (projects: readonly Project[]): Map<string, string> =>
  new Map(projects.flatMap((p) => (p.repo ? [[p.name.toLowerCase(), p.repo] as const] : [])))

/** Normalised folder (`./a\\b/` → `a/b`), or why it cannot be used. */
export function cleanFolder(input: unknown): string | { error: string } {
  if (typeof input !== 'string') return { error: 'folder must be a folder inside the repo, such as agent/todos' }
  if (/[\u0000-\u001f\u007f]/.test(input)) return { error: 'folder must not contain control characters' }
  const raw = input.trim().replace(/\\/g, '/')
  if (raw.startsWith('/') || raw.startsWith('~') || /^[a-zA-Z]:\//.test(raw)) return { error: 'folder must be relative to the repo' }
  const folder = raw.replace(/\/{2,}/g, '/').replace(/^(\.\/)+/, '').replace(/\/+$/, '')
  if (!folder) return { error: 'folder must be a folder inside the repo, such as agent/todos' }
  const parts = folder.split('/')
  if (parts.some((p) => p === '.' || p === '..')) return { error: 'folder must stay inside the repo' }
  if (parts[0].toLowerCase() === '.git') return { error: 'folder cannot be inside .git' }
  if (folder.length > 200 || parts.length > 8) return { error: 'folder is too long: at most 8 levels and 200 characters' }
  return folder
}

/** The other project connected to the same repo and folder (case-insensitive), if any. */
export const folderOwner = (projects: readonly Project[], repo: string, folder: string, except?: Project): Project | undefined =>
  projects.find(
    (p) =>
      p !== except &&
      p.name.toLowerCase() !== except?.name.toLowerCase() &&
      p.repo?.toLowerCase() === repo.toLowerCase() &&
      p.folder?.toLowerCase() === folder.toLowerCase()
  )

export const isConnected = (p: Project): p is Project & { repo: string; folder: string } => p.repo !== null && p.folder !== null

/** Lower-case project → its colour. */
export const projectColors = (projects: readonly Project[]): Record<string, TagColor> =>
  Object.fromEntries(projects.map((p) => [p.name.toLowerCase(), p.color]))

/** The other project already linked to `repo`, if any. */
export const repoOwner = (projects: readonly Project[], repo: string, except?: Project): Project | undefined =>
  projects.find((p) => p !== except && p.repo?.toLowerCase() === repo.toLowerCase())

/** A renamed project's to-dos follow it and keep their refs. */
export const renameTodos = (todos: readonly Todo[], from: string, to: string): Todo[] =>
  todos.map((t) => (t.project?.toLowerCase() === from.toLowerCase() ? { ...t, project: to } : t))

/**
 * Its to-dos move to No project, or, for a connected project, are deleted from Kanso (their files stay);
 * sub-issues of a deleted to-do lose their parent. No file is deleted.
 */
export function removeProject(
  todos: readonly Todo[],
  projects: readonly Project[],
  project: Project
): { todos: Todo[]; projects: Project[]; moved: number; deleted: number } {
  const key = project.name.toLowerCase()
  const gone = new Set(todos.filter((t) => t.project?.toLowerCase() === key).map((t) => t.id))
  const next = projects.filter((p) => p !== project)
  if (isConnected(project)) {
    const kept = todos
      .filter((t) => !gone.has(t.id))
      .map((t) => (t.parentId && gone.has(t.parentId) ? { ...t, parentId: null } : t))
    return { todos: kept, projects: next, moved: 0, deleted: gone.size }
  }
  return { todos: todos.map((t) => (gone.has(t.id) ? { ...t, project: null } : t)), projects: next, moved: gone.size, deleted: 0 }
}
