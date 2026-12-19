// Short per-project addresses such as `WEB-12`.
import { REF_PATTERN, type Todo } from './model'

export const REFS_KEY = 'refs'

/** Prefix of to-dos without a project. */
export const NO_PROJECT_PREFIX = 'K'

/** A prefix given in Settings or `.kanso/config.json`: 2–6 uppercase letters or digits, starting with a letter. */
export const PREFIX_PATTERN = /^[A-Z][A-Z0-9]{1,5}$/

/**
 * `prefixes`: lower-case project → its prefix, kept even when the project empties; `next`: prefix → next number;
 * `former`: prefixes a project used before (its to-dos keep them); `retired`: prefixes of deleted projects, never
 * given again, whose to-dos keep their refs without a project.
 */
export type RefState = {
  prefixes: Record<string, string>
  next: Record<string, number>
  former?: Record<string, string[]>
  retired?: string[]
}

const isPrefix = (value: unknown): value is string => typeof value === 'string' && PREFIX_PATTERN.test(value)

export function parseRefState(value: unknown): RefState {
  const r = typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  const record = <T>(v: unknown, ok: (x: unknown) => x is T): Record<string, T> =>
    typeof v === 'object' && v !== null && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => ok(x))) : {}
  const retired = Array.isArray(r.retired) ? [...new Set(r.retired.filter(isPrefix))] : []
  const former: Record<string, string[]> = {}
  if (typeof r.former === 'object' && r.former !== null && !Array.isArray(r.former)) {
    for (const [key, list] of Object.entries(r.former)) {
      const prefixes = Array.isArray(list) ? [...new Set(list.filter(isPrefix))] : []
      if (prefixes.length) former[key] = prefixes
    }
  }
  return {
    prefixes: record(r.prefixes, isPrefix),
    next: record(r.next, (x): x is number => typeof x === 'number' && Number.isInteger(x) && x > 0),
    ...(Object.keys(former).length ? { former } : {}),
    ...(retired.length ? { retired } : {})
  }
}

/**
 * Gives a project `prefix`, keeping its old one in `former` so its to-dos keep their addresses. Refuses a prefix that is
 * invalid, used by another project, or was a deleted project's.
 */
export function setPrefix(state: RefState, project: string, prefix: string): RefState | { error: string } {
  const value = typeof prefix === 'string' ? prefix.trim() : ''
  if (!PREFIX_PATTERN.test(value)) return { error: 'prefix must be 2 to 6 uppercase letters or digits, starting with a letter' }
  const key = project.toLowerCase()
  const owner =
    Object.entries(state.prefixes).find(([other, used]) => other !== key && used === value) ??
    Object.entries(state.former ?? {}).find(([other, list]) => other !== key && list.includes(value))
  if (owner) return { error: `prefix ${value} is used by ${owner[0]}` }
  if (state.retired?.includes(value)) return { error: `prefix ${value} was used by a deleted project` }
  const old = state.prefixes[key]
  if (old === value) return state
  const former = { ...state.former }
  const history = [...new Set([...(former[key] ?? []), ...(old ? [old] : [])])].filter((p) => p !== value)
  if (history.length) former[key] = history
  else delete former[key]
  return {
    prefixes: { ...state.prefixes, [key]: value },
    next: { ...state.next },
    ...(Object.keys(former).length ? { former } : {}),
    ...(state.retired?.length ? { retired: state.retired } : {})
  }
}

/** A renamed project keeps its prefix and its former ones, so its future to-dos keep their series; a prefix left under the new name retires. */
export function renamePrefix(state: RefState, from: string, to: string): RefState {
  const [old, key] = [from.toLowerCase(), to.toLowerCase()]
  if (old === key) return state
  const prefix = state.prefixes[old]
  const moved = state.former?.[old]
  if (prefix === undefined && !moved?.length) return state
  const prefixes = { ...state.prefixes }
  delete prefixes[old]
  const stale = prefix !== undefined ? prefixes[key] : undefined
  if (prefix !== undefined) prefixes[key] = prefix
  const former = { ...state.former }
  if (moved?.length) former[key] = [...new Set([...(former[key] ?? []), ...moved])]
  delete former[old]
  const next: RefState = {
    prefixes,
    next: state.next,
    ...(Object.keys(former).length ? { former } : {}),
    ...(state.retired?.length ? { retired: state.retired } : {})
  }
  return stale ? withRetired(next, stale) : next
}

/** A deleted project's prefixes are never given again; its to-dos keep their refs. */
export function retirePrefix(state: RefState, project: string): RefState {
  const key = project.toLowerCase()
  const prefix = state.prefixes[key]
  const moved = state.former?.[key]
  if (prefix === undefined && !moved?.length) return state
  const { [key]: _prefix, ...prefixes } = state.prefixes
  const former = { ...state.former }
  delete former[key]
  const retired = [...new Set([...(state.retired ?? []), ...[prefix, ...(moved ?? [])].filter(isPrefix)])]
  return {
    prefixes,
    next: state.next,
    ...(Object.keys(former).length ? { former } : {}),
    ...(retired.length ? { retired } : {})
  }
}

const withRetired = (state: RefState, prefix: string): RefState => ({
  ...state,
  retired: [...new Set([...(state.retired ?? []), prefix])]
})

export function parseRef(ref: string): { prefix: string; number: number } | null {
  const match = REF_PATTERN.exec(ref)
  return match ? { prefix: match[1], number: Number(match[2]) } : null
}

/** Prefixes to try for a project, best first, each 2–4 uppercase letters or digits, starting with a letter. */
export function prefixCandidates(project: string): string[] {
  const words = project
    .normalize('NFKD')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean)
  const compact = words.join('') || 'PRJ'
  const initials = words.map((w) => w[0]).join('')
  const base = words.length > 1 && initials.length >= 2 ? initials.slice(0, 4) : compact.slice(0, 3)
  const numbered = Array.from({ length: 98 }, (_, i) => `${base.slice(0, i < 8 ? 3 : 2)}${i + 2}`)
  const all = [base, compact.slice(0, 3), compact.slice(0, 4), compact.slice(0, 2), ...numbered]
  const valid = [...new Set(all)].filter((p) => p.length <= 4 && PREFIX_PATTERN.test(p))
  return valid.length ? valid : ['PRJ']
}

/**
 * Gives every to-do a ref with its project's prefix. An address read from a file is kept as written when it is valid
 * and no other to-do has it; missing and duplicate refs get the prefix's next number, oldest to-do first. Numbers are
 * never reused, and numbering continues after any address a file has. A to-do without a project keeps a ref of a deleted
 * project's (retired) prefix.
 */
export function withRefs(todos: readonly Todo[], state: RefState): { todos: Todo[]; state: RefState; changed: boolean } {
  const prefixes = { ...state.prefixes }
  const next = { ...state.next }
  const former = { ...state.former }
  const retired = new Set(state.retired)
  const prefixOf = (project: string | null): string => {
    if (!project) return NO_PROJECT_PREFIX
    const key = project.toLowerCase()
    if (!prefixes[key]) {
      // A re-created project takes back a retired prefix its own to-dos read from a file still hold.
      const reclaimed = todos
        .filter((t) => t.project?.toLowerCase() === key)
        .map((t) => parseRef(t.ref)?.prefix)
        .find((p) => p !== undefined && retired.has(p) && !Object.values(prefixes).includes(p))
      const taken = new Set([...Object.values(prefixes), ...Object.values(former).flat(), ...retired])
      prefixes[key] = reclaimed ?? prefixCandidates(project).find((p) => !taken.has(p)) ?? key
      retired.delete(prefixes[key])
    }
    return prefixes[key]
  }
  /** A prefix an active project has. A retired one is free for an address read from a file, and may be taken back. */
  const owned = (prefix: string): boolean => Object.values(prefixes).includes(prefix)
  /** A to-do keeps its address under its project's current or former prefix, or a prefix no active project owns (as a file may have). */
  const keeps = (t: Todo, prefix: string): boolean => {
    const own = parseRef(t.ref)?.prefix
    if (!own) return false
    if (own === prefix) return true
    return (t.project ? (former[t.project.toLowerCase()] ?? []) : []).includes(own) || !owned(own)
  }
  for (const t of todos) {
    const ref = parseRef(t.ref)
    if (ref) next[ref.prefix] = Math.max(next[ref.prefix] ?? 1, ref.number + 1)
  }
  const oldestFirst = todos.map((t, i) => ({ t, i })).sort((a, b) => a.t.createdAt - b.t.createdAt || a.i - b.i)
  const seen = new Set<string>()
  const refs = new Map<string, string>()
  for (const { t } of oldestFirst) {
    const prefix = prefixOf(t.project)
    if (keeps(t, prefix) && !seen.has(t.ref)) {
      seen.add(t.ref)
      continue
    }
    const number = next[prefix] ?? 1
    next[prefix] = number + 1
    refs.set(t.id, `${prefix}-${number}`)
    seen.add(`${prefix}-${number}`)
  }
  const out: RefState = {
    prefixes,
    next,
    ...(Object.keys(former).length ? { former } : {}),
    ...(retired.size ? { retired: [...retired] } : {})
  }
  const changed = refs.size > 0 || JSON.stringify(out) !== JSON.stringify(state)
  return {
    todos: refs.size ? todos.map((t) => (refs.has(t.id) ? { ...t, ref: refs.get(t.id)! } : t)) : [...todos],
    state: out,
    changed
  }
}

/** Case-insensitive. */
export const findByRef = (todos: readonly Todo[], ref: string): Todo | undefined =>
  todos.find((t) => t.ref && t.ref === ref.trim().toUpperCase())
