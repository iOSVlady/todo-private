// What a bot leaves for its owner to look at: before and after, how it was reproduced, and how to test it.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { REVIEW_PAIRS, REVIEW_TEXT, SIDE_TEXT, type ReviewPair, type ReviewSide } from './model'

let dir = join(homedir(), '.orca', 'todo-private', 'images')
/** Tests keep their pictures elsewhere. */
export const setImagesDir = (next: string): void => {
  dir = next
}

/** A panel answer is at most 1 MiB of JSON, and base64 adds a third. */
const IMAGE_BYTES = 650_000
const IMAGE_ID = /^[a-z0-9-]{6,40}$/
const pathOf = (id: string): string => join(dir, `${id}.jpg`)

const tool = (): string =>
  ['/home/linuxbrew/.linuxbrew/bin/ffmpeg', '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'].find((p) => existsSync(p)) ?? 'ffmpeg'

const convert = (from: string, to: string, side: number, quality: number): Promise<void> =>
  new Promise((resolve, reject) => {
    const filter = `scale='min(${side},iw)':'min(${side},ih)':force_original_aspect_ratio=decrease`
    execFile(
      tool(),
      ['-loglevel', 'error', '-y', '-i', `file:${from}`, '-frames:v', '1', '-vf', filter, '-q:v', String(quality), `file:${to}`],
      { timeout: 20_000, signal: new AbortController().signal, maxBuffer: 1024 * 1024 },
      (error) => (error ? reject(error) : resolve())
    )
  })

const bad = (text: string): Error => Object.assign(new Error(text), { code: 'invalid_params' })

/** Keeps a small copy of the picture at `path`, so it stays when the original is gone; resolves to its id. */
async function keepImage(path: string, id: string): Promise<string> {
  if (!path.startsWith('/')) throw bad(`image must be an absolute path: ${path}`)
  if (!existsSync(path)) throw bad(`no such image: ${path}`)
  await mkdir(dir, { recursive: true })
  for (const [side, quality] of [[1800, 3], [1400, 5], [1000, 8]]) {
    try {
      await convert(path, pathOf(id), side, quality)
    } catch {
      throw bad(`not a picture that can be read: ${path}`)
    }
    if ((await stat(pathOf(id))).size <= IMAGE_BYTES) return id
  }
  await rm(pathOf(id), { force: true })
  throw bad(`the picture is too large: ${path}`)
}

/** Where the hub keeps a picture, for a bot to open. */
export const imagePath = (id: string): string => pathOf(id)

/** A picture pasted in a panel: a JPEG data URL it already made small. */
export async function keepPasted(dataUrl: string, id: string): Promise<string> {
  const base64 = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl)?.[1]
  if (!base64 || base64.length > IMAGE_BYTES * 1.4) throw bad('image must be a JPEG data URL under 650 KB')
  if (!base64.startsWith('/9j/')) throw bad('image is not a JPEG')
  await mkdir(dir, { recursive: true })
  await writeFile(pathOf(id), base64, 'base64')
  return id
}

/** Whether a picture id from this hub is still kept. */
export const hasImage = (id: string): boolean => IMAGE_ID.test(id) && existsSync(pathOf(id))

/** A bot's picture by absolute path, kept like a review picture. */
export const keepFile = (path: string, id: string): Promise<string> => keepImage(path, id)

export async function readImage(id: string): Promise<string> {
  if (!IMAGE_ID.test(id) || !existsSync(pathOf(id))) throw bad('that picture is gone')
  const base64 = await readFile(pathOf(id), 'base64')
  return `data:image/jpeg;base64,${base64}`
}

/** Removes copies no to-do shows any more; new ones may still be on their way into the list. */
export async function sweepImages(used: ReadonlySet<string>): Promise<void> {
  for (const name of await readdir(dir).catch((): string[] => [])) {
    const id = name.replace(/\.jpg$/, '')
    if (used.has(id) || Date.now() - (await stat(join(dir, name))).mtimeMs < 3_600_000) continue
    await rm(join(dir, name), { force: true })
  }
}

const record = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

export function textIn(value: unknown, name: string): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw bad(`${name} must be a string (markdown)`)
  if (value.length > REVIEW_TEXT) throw bad(`${name} must be at most ${REVIEW_TEXT} characters`)
  return value.trim()
}

/** Reads `pairs` of a request, copying its pictures. */
export async function pairsIn(value: unknown, newId: () => string): Promise<ReviewPair[]> {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.length > REVIEW_PAIRS) throw bad(`pairs must be a list of at most ${REVIEW_PAIRS}`)
  const side = async (v: unknown, name: string): Promise<ReviewSide | null> => {
    if (v === undefined || v === null) return null
    const { text, image } = record(v)
    if (typeof image === 'string' && image) return { image: await keepImage(image, newId()) }
    if (typeof text !== 'string' || !text.trim()) throw bad(`${name} must be {"text":"…"} or {"image":"/absolute/path.png"}`)
    if (text.length > SIDE_TEXT) throw bad(`${name} text must be at most ${SIDE_TEXT} characters`)
    return { text: text.trim() }
  }
  const pairs: ReviewPair[] = []
  for (const v of value) {
    const { title, before, after } = record(v)
    const pair = { title: typeof title === 'string' ? title.trim().slice(0, 200) : '', before: await side(before, 'before'), after: await side(after, 'after') }
    if (!pair.before && !pair.after) throw bad('each pair needs before, after or both')
    pairs.push(pair)
  }
  return pairs
}
