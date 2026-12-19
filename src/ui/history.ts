// Back/forward through the views, like a browser's history.

/** The panel's pages; the board shows them in its drawer. */
export type Page = 'settings' | 'projects' | 'guide' | 'connect'
export type Entry = { kind: 'list' } | { kind: 'details'; id: string } | { kind: Page }
export type History = { readonly entries: readonly Entry[]; readonly index: number }

export const LIST: Entry = { kind: 'list' }

export const startHistory = (): History => ({ entries: [LIST], index: 0 })

const same = (a: Entry, b: Entry): boolean =>
  a.kind === 'details' ? b.kind === 'details' && a.id === b.id : a.kind === b.kind

export const current = (h: History): Entry => h.entries[h.index] ?? LIST
export const currentId = (h: History): string | null => {
  const entry = current(h)
  return entry.kind === 'details' ? entry.id : null
}
export const previous = (h: History): Entry | undefined => h.entries[h.index - 1]
export const canBack = (h: History): boolean => h.index > 0
export const canForward = (h: History): boolean => h.index < h.entries.length - 1

/** Drops the forward tail; showing what is already shown changes nothing. */
export function push(h: History, entry: Entry): History {
  if (same(current(h), entry)) return h
  return { entries: [...h.entries.slice(0, h.index + 1), entry], index: h.index + 1 }
}

export const back = (h: History): History => (canBack(h) ? { entries: h.entries, index: h.index - 1 } : h)
export const forward = (h: History): History => (canForward(h) ? { entries: h.entries, index: h.index + 1 } : h)

/** Removes to-dos that no longer exist and merges the repeats this leaves; a removed current entry falls back to the one before it. Unchanged history is returned as is. */
export function prune(h: History, exists: (id: string) => boolean): History {
  const entries: Entry[] = []
  let index = 0
  h.entries.forEach((entry, i) => {
    const kept = entry.kind !== 'details' || exists(entry.id)
    if (kept && !(entries.length > 0 && same(entries[entries.length - 1], entry))) entries.push(entry)
    if (i === h.index) index = Math.max(0, entries.length - 1)
  })
  if (entries.length === 0) return startHistory()
  if (entries.length === h.entries.length) return h
  return { entries, index }
}
