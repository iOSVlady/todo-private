// Storage in parts: Orca keeps each value under 256 KB per key, so a long list is split by item.
import type { JsonValue } from 'orca'

/** The plugin's JSON store: what the worker and panels have. */
export type Storage = {
  get(key: string): Promise<JsonValue | null>
  set(key: string, value: JsonValue): Promise<void>
  delete(key: string): Promise<void>
  keys(): Promise<string[]>
}

/** The most one part may take, UTF-8: under Orca's 262144 bytes a key with room for the rest. */
export const PART_BYTES = 200_000

type Index = { chunked: 1; gen: string; parts: number }

const isIndex = (value: JsonValue | null): value is Index => {
  const r = typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, JsonValue>) : null
  return r?.chunked === 1 && typeof r.gen === 'string' && !!r.gen && typeof r.parts === 'number' && Number.isInteger(r.parts) && r.parts > 0
}

const encoder = new TextEncoder()

const partKey = (key: string, gen: string, part: number): string => `${key}.${gen}.${part}`

let last = 0
/** A generation newer than any before, in this process: its base36 time, then a nonce. */
function newGen(): string {
  const now = Math.max(Date.now(), last + 1)
  last = now
  return `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

const timeOf = (gen: string): number => {
  const time = Number.parseInt(gen.slice(0, gen.indexOf('-')), 36)
  return Number.isFinite(time) ? time : 0
}

/**
 * Writes `value` as parts of at most `PART_BYTES` each, by item (an item is never split), then the index
 * last, then removes every other generation's parts. A list that fits is one part, so the shape is uniform.
 */
export async function writeChunked(storage: Storage, key: string, value: JsonValue): Promise<void> {
  if (!Array.isArray(value)) throw new Error(`${key} must be a list to be stored in parts`)
  const gen = newGen()
  const parts: JsonValue[][] = []
  let part: JsonValue[] = []
  let size = 2
  for (const item of value) {
    const itemBytes = encoder.encode(JSON.stringify(item)).length
    if (itemBytes + 2 > PART_BYTES) {
      throw new Error(`One ${key} item is ${itemBytes} bytes; at most ${PART_BYTES} fit in a part. Shorten it and try again.`)
    }
    if (part.length && size + itemBytes + 2 > PART_BYTES) {
      parts.push(part)
      part = []
      size = 2
    }
    size += itemBytes + (part.length ? 2 : 0)
    part.push(item)
  }
  parts.push(part)
  for (let i = 0; i < parts.length; i++) await storage.set(partKey(key, gen, i), parts[i])
  const index: JsonValue = { chunked: 1, gen, parts: parts.length }
  await storage.set(key, index)
  const prefix = `${key}.`
  const kept = `${key}.${gen}.`
  for (const other of await storage.keys()) if (other.startsWith(prefix) && !other.startsWith(kept)) await storage.delete(other)
}

/** Reads the parts of `gen`, or null when one is missing. */
async function readParts(storage: Storage, key: string, gen: string, parts: number): Promise<JsonValue[] | null> {
  const out: JsonValue[] = []
  for (let i = 0; i < parts; i++) {
    const part = await storage.get(partKey(key, gen, i))
    if (!Array.isArray(part)) return null
    out.push(...part)
  }
  return out
}

/** The newest complete generation older than `except`, from its parts' keys, or null. */
async function previousParts(storage: Storage, key: string, except: string): Promise<JsonValue[] | null> {
  const gens = new Map<string, { count: number; max: number }>()
  const prefix = `${key}.`
  for (const other of await storage.keys()) {
    if (!other.startsWith(prefix)) continue
    const rest = other.slice(prefix.length)
    const at = rest.lastIndexOf('.')
    if (at <= 0) continue
    const gen = rest.slice(0, at)
    const index = Number(rest.slice(at + 1))
    if (gen === except || !Number.isInteger(index) || index < 0) continue
    const found = gens.get(gen) ?? { count: 0, max: -1 }
    found.count++
    found.max = Math.max(found.max, index)
    gens.set(gen, found)
  }
  const time = timeOf(except)
  const older = [...gens]
    .filter(([gen, g]) => g.count === g.max + 1 && timeOf(gen) < time)
    .sort(([a], [b]) => timeOf(b) - timeOf(a))
  for (const [gen, g] of older) {
    const parts = await readParts(storage, key, gen, g.max + 1)
    if (parts) return parts
  }
  return null
}

/**
 * The list under `key`: a plain array as older versions stored it, or the parts its index names. A missing
 * part falls back to the newest complete generation before it, else throws.
 */
export async function readChunked(storage: Storage, key: string): Promise<JsonValue | null> {
  const raw = await storage.get(key)
  if (!isIndex(raw)) return raw
  const parts = await readParts(storage, key, raw.gen, raw.parts)
  if (parts) return parts
  const previous = await previousParts(storage, key, raw.gen)
  if (previous) return previous
  throw new Error(`Could not read ${key}: one of its stored parts is missing`)
}

/**
 * A reload driven by storage changes: one runs at a time, and changes arriving during it queue one more.
 * A failed run goes to `fail` (quiet by default) and never rejects, so a burst leaves nothing uncaught.
 */
export function coalesceReload(load: () => Promise<void>, fail: (error: unknown) => void = () => undefined): () => void {
  let running = false
  let queued = false
  const run = (): void => {
    if (running) {
      queued = true
      return
    }
    running = true
    Promise.resolve()
      .then(load)
      .catch((error: unknown) => {
        try {
          fail(error)
        } catch {
          // A reporter that throws must not leave the reload chain rejected.
        }
      })
      .finally(() => {
        running = false
        if (!queued) return
        queued = false
        run()
      })
  }
  return run
}
