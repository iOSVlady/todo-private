// One list on two computers. The hub keeps it; the other computer ("client") passes every request to the hub's
// plugin through the Orca CLI and keeps a copy in its own storage, so it opens at once and still reads offline.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { JsonValue } from 'orca'
import { BOTS_KEY } from './bots'
import { NOTES_KEY } from './notes'
import { STORAGE_KEY, TAG_COLORS_KEY } from './model'
import { PROJECTS_KEY } from './projects'
import { REFS_KEY } from './refs'
import { readChunked, writeChunked, type Storage } from './store'
import { CONFLICTS_KEY, FOLDER_STATUS_KEY } from './todofile'

/** `{ environment, label }` on a client; absent on the hub or a lone computer. */
export const HUB_KEY = 'sync.hub'
/** `{ label, online }`, for the Settings page. */
export const SYNC_STATE_KEY = 'sync.state'
/** The client's own list as it was before it joined. */
export const BEFORE_KEY = 'sync.before'

const LISTS = [STORAGE_KEY, NOTES_KEY] as const
const VALUES = [PROJECTS_KEY, REFS_KEY, TAG_COLORS_KEY, FOLDER_STATUS_KEY, CONFLICTS_KEY, BOTS_KEY] as const
export const isShared = (key: string): boolean => [...LISTS, ...VALUES].some((k) => k === key)

export type Hub = { environment: string; label: string }
export type Snapshot = { boot: string; rev: number; data: Record<string, JsonValue> }

/** How long the hub holds a snapshot request while nothing changes, and how long the client lets it. */
export const HOLD_MS = 50_000
const HOLD_TIMEOUT_MS = 60_000
const REQUEST_TIMEOUT_MS = 30_000
const RETRY_MS = [2000, 5000, 15_000, 30_000] as const

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

export function parseHub(value: unknown): Hub | null {
  const { environment, label } = record(value)
  // Never an option to the CLI: a plain name.
  if (typeof environment !== 'string' || !/^[\w][\w .-]*$/.test(environment)) return null
  return { environment, label: typeof label === 'string' && label ? label : environment }
}

export const computerName = (platform: string = process.platform): string =>
  platform === 'darwin' ? 'Mac' : platform === 'win32' ? 'Windows' : 'Linux'

export async function readShared(storage: Storage): Promise<Record<string, JsonValue>> {
  const data: Record<string, JsonValue> = {}
  for (const key of LISTS) data[key] = (await readChunked(storage, key)) ?? []
  for (const key of VALUES) data[key] = await storage.get(key)
  return data
}

/** Writes what differs; the list last, so its watchers find the rest in place. */
export async function writeShared(storage: Storage, data: Record<string, JsonValue>): Promise<void> {
  const same = (a: JsonValue | null, b: JsonValue | null): boolean => JSON.stringify(a) === JSON.stringify(b)
  for (const key of VALUES) {
    const next = data[key] ?? null
    if (same(await storage.get(key), next)) continue
    if (next === null) await storage.delete(key)
    else await storage.set(key, next)
  }
  for (const key of [NOTES_KEY, STORAGE_KEY]) {
    const next = data[key]
    if (Array.isArray(next) && !same((await readChunked(storage, key)) ?? [], next)) await writeChunked(storage, key, next)
  }
}

const failure = (message: string, code: string): Error => Object.assign(new Error(message), { code })

/** The CLI of the Orca app this worker runs in, else the one on PATH. */
function cliPath(): string {
  const names = process.platform === 'win32' ? ['orca.cmd'] : ['orca', 'orca-ide']
  for (let dir = dirname(process.execPath), up = 0; up < 8; dir = dirname(dir), up++) {
    for (const at of names.flatMap((name) => [join(dir, 'bin', name), join(dir, 'resources', 'bin', name), join(dir, 'Resources', 'bin', name)])) {
      if (/resources/i.test(at) && existsSync(at)) return at
    }
  }
  const app = '/Applications/Orca.app/Contents/Resources/bin/orca'
  return existsSync(app) ? app : names[0]
}

export type Runner = (args: string[], timeoutMs: number, signal: AbortSignal) => Promise<string>
const runCli: Runner = (args, timeout, signal) =>
  new Promise((resolve, reject) => {
    execFile(cliPath(), args, { timeout, signal, maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => {
      // A refusal exits 1 with its reason as JSON.
      if (stdout.trim()) resolve(stdout)
      else reject(error ?? new Error('no answer'))
    })
  })
let runner = runCli
/** Tests stand in for the CLI; null restores it. */
export const setRunner = (next: Runner | null): void => {
  runner = next ?? runCli
}

/** One answer of this computer's Orca CLI, parsed; a refusal rejects with its reason. */
export async function askOrca(args: string[], timeoutMs = 20_000): Promise<unknown> {
  let answer: Record<string, unknown>
  try {
    answer = record(JSON.parse(await runner([...args, '--json'], timeoutMs, new AbortController().signal)))
  } catch (why) {
    throw failure(`Orca did not answer: ${why instanceof Error ? why.message.slice(0, 300) : 'no reason'}`, 'unavailable')
  }
  if (answer.ok === true) return answer
  const text = record(answer.error).message
  throw failure(typeof text === 'string' ? text : 'Orca refused', 'action_failed')
}

export type Client = {
  hub: Hub
  /** Runs `name` on the hub; `pull` brings the copy up to date before it answers. */
  request(name: string, input: unknown, pull?: boolean): Promise<JsonValue>
  stop(): void
}

export function connectHub(hub: Hub, pluginKey: string, storage: Storage, log: (text: string) => void): Client {
  const stopped = new AbortController()
  let applied = { boot: '', rev: -1 }
  let online: boolean | null = null
  let applying: Promise<void> = Promise.resolve()

  const setOnline = (next: boolean): void => {
    if (online === next) return
    online = next
    storage.set(SYNC_STATE_KEY, { label: hub.label, online: next }).catch(() => undefined)
  }

  async function call(name: string, input: unknown, timeoutMs: number): Promise<JsonValue> {
    const args = ['plugin', 'dev', 'request', pluginKey, name, '--environment', hub.environment, '--timeout-ms', String(timeoutMs), '--json']
    if (input !== undefined && input !== null) args.push('--data', JSON.stringify(input))
    let answer: Record<string, unknown>
    try {
      answer = record(JSON.parse(await runner(args, timeoutMs + 5000, stopped.signal)))
    } catch {
      setOnline(false)
      throw failure(`${hub.label} is not reachable. The list is read-only until it is back.`, 'unavailable')
    }
    if (answer.ok === true) {
      setOnline(true)
      return (record(answer.result).result ?? null) as JsonValue
    }
    const error = record(answer.error)
    const code = record(error.data).requestCode
    const text = typeof error.message === 'string' ? error.message : 'failed'
    if (error.code === 'plugin_request_failed') {
      setOnline(true)
      throw failure(text.replace(/^\S+ answered \S+ with \w+: /, ''), typeof code === 'string' ? code : 'action_failed')
    }
    setOnline(false)
    throw failure(`${hub.label} is not reachable. The list is read-only until it is back.`, 'unavailable')
  }

  const apply = (value: JsonValue): Promise<void> => {
    const snapshot = value as unknown as Snapshot
    applying = applying.catch(() => undefined).then(async () => {
      if (stopped.signal.aborted || !snapshot?.data) return
      // An answer held while a newer one was applied is old news.
      if (snapshot.boot === applied.boot && snapshot.rev <= applied.rev) return
      await writeShared(storage, snapshot.data)
      applied = { boot: snapshot.boot, rev: snapshot.rev }
    })
    return applying
  }

  const pause = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, ms)
      stopped.signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true })
    })

  async function follow(): Promise<void> {
    let failed = 0
    while (!stopped.signal.aborted) {
      try {
        await apply(await call('sync.snapshot', applied, HOLD_TIMEOUT_MS))
        failed = 0
      } catch (error) {
        if (stopped.signal.aborted) return
        if (failed === 0) log(`Sync with ${hub.label} stopped: ${error instanceof Error ? error.message : 'failed'}`)
        await pause(RETRY_MS[Math.min(failed++, RETRY_MS.length - 1)])
      }
    }
  }
  void follow()

  return {
    hub,
    async request(name, input, pull = false) {
      const result = await call(name, input, REQUEST_TIMEOUT_MS)
      if (pull) await call('sync.snapshot', null, REQUEST_TIMEOUT_MS).then(apply).catch(() => undefined)
      return result
    },
    stop: () => stopped.abort()
  }
}

/** The hub's side: counts changes of the shared keys and holds a snapshot request until there is one the client has not seen. */
export function snapshots(storage: Storage, holdMs = HOLD_MS): { changed(key: string): void; next(input: unknown): Promise<Snapshot>; stop(): void } {
  const boot = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  let rev = 0
  const waiting = new Set<() => void>()
  const wake = (): void => {
    for (const go of [...waiting]) go()
  }
  return {
    changed: (key) => {
      if (!isShared(key)) return
      rev++
      wake()
    },
    async next(input) {
      const seen = record(input)
      if (seen.boot === boot && seen.rev === rev) {
        await new Promise<void>((resolve) => {
          const go = (): void => {
            clearTimeout(timer)
            waiting.delete(go)
            resolve()
          }
          const timer = setTimeout(go, holdMs)
          waiting.add(go)
        })
      }
      // The revision first: a change during the read makes the next request answer at once.
      const at = rev
      return { boot, rev: at, data: await readShared(storage) }
    },
    stop: wake
  }
}
