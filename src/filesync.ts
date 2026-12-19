// File storage, Node side: reads, atomic writes and deletes under each repo's .kanso/todos.
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { type DirSample, SCAN_LIMITS, skipDir } from './folders'
import { ignoreList, KANSO_IGNORE } from './todofile'

const missing = (error: unknown): boolean => (error as { code?: string } | null)?.code === 'ENOENT'

/** Null when the file does not exist. */
export async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (missing(error)) return null
    throw error
  }
}

/** Writes a temp file beside `path`, then renames it over, so readers never see half a file. */
export async function writeAtomic(path: string, text: string): Promise<void> {
  await mkdir(path.slice(0, path.lastIndexOf('/')), { recursive: true })
  const temp = `${path}.${Math.random().toString(36).slice(2, 8)}.tmp`
  await writeFile(temp, text)
  try {
    await rename(temp, path)
  } catch (error) {
    await rm(temp, { force: true })
    throw error
  }
}

/** Creates `path` holding `text` unless it exists; never overwrites. */
export async function ensureFile(path: string, text: string): Promise<void> {
  if ((await readText(path)) === null) await writeAtomic(path, text)
}

export const removeFile = (path: string): Promise<void> => rm(path, { force: true })

/** `path`'s mtime and `mtime:size` stamp, or null when it does not exist: a different stamp is a change. */
export async function fileStamp(path: string): Promise<{ sig: string; mtime: number } | null> {
  try {
    const s = await stat(path)
    return { sig: `${s.mtimeMs}:${s.size}`, mtime: s.mtimeMs }
  } catch (error) {
    if (missing(error)) return null
    throw error
  }
}

/** The `.md` files in `dir`, or null when it does not exist. */
export async function listMarkdown(dir: string): Promise<string[] | null> {
  try {
    return (await readdir(dir)).filter((name) => name.endsWith('.md')).sort()
  } catch (error) {
    if (missing(error)) return null
    throw error
  }
}

/** A repo's main checkout has a `.git` folder; its other worktrees have a `.git` file. */
export const isMainCheckout = (path: string): Promise<boolean> =>
  stat(`${path}/.git`).then(
    (s) => s.isDirectory(),
    () => false
  )

/**
 * Lists `.md` folders under `root`, breadth-first, without following symlinks, sampling a few files per folder.
 * The root itself is never a candidate: connecting a repo's top level would sweep in its docs.
 */
export async function scanTree(root: string, limits: typeof SCAN_LIMITS = SCAN_LIMITS): Promise<{ dirs: DirSample[]; truncated: boolean }> {
  const base = root.replace(/[\\/]+$/, '')
  const dirs: DirSample[] = []
  let truncated = false
  let listed = 0
  let entries = 0
  let reads = 0
  let level = ['']
  for (let depth = 0; level.length > 0; depth++) {
    const next: string[] = []
    for (const rel of level) {
      if (listed >= limits.dirs) {
        truncated = true
        break
      }
      listed++
      const items = await readdir(rel ? `${base}/${rel}` : base, { withFileTypes: true }).catch(() => [])
      if (entries + items.length > limits.entries) truncated = true
      const seen = items.slice(0, Math.max(0, limits.entries - entries)).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      entries += seen.length
      const md: string[] = []
      for (const item of seen) {
        const path = rel ? `${rel}/${item.name}` : item.name
        if (item.isDirectory() && !skipDir(item.name)) {
          if (depth < limits.depth) next.push(path)
          else truncated = true
        } else if (item.isFile() && item.name.endsWith('.md')) md.push(item.name)
      }
      if (!rel || md.length === 0) continue
      if (seen.some((item) => item.name === KANSO_IGNORE)) {
        const ignored = ignoreList(await readText(`${base}/${rel}/${KANSO_IGNORE}`))
        md.splice(0, md.length, ...md.filter((n) => !ignored(n)))
        if (md.length === 0) continue
      }
      const samples: DirSample['samples'] = []
      for (const name of md) {
        if (samples.length >= limits.perDir || reads >= limits.reads) {
          truncated = true
          break
        }
        const file = `${base}/${rel}/${name}`
        if (((await stat(file).catch(() => null))?.size ?? Infinity) > limits.maxBytes) continue
        reads++
        const text = await readText(file)
        if (text !== null) samples.push({ name, text })
      }
      dirs.push({ path: rel, md, samples })
    }
    level = next
  }
  return { dirs, truncated }
}
