// todo.txt, pure side: its lines as to-do fields, for importing into a connected folder.
import type { FileTodo } from './todofile'

/** One todo.txt line as to-do fields; `extra`: its `key:value` tags as front-matter lines. */
export type TodoTxtTask = Pick<FileTodo, 'title' | 'status' | 'priority' | 'tags' | 'links' | 'createdAt' | 'doneAt'> & { extra?: string }

const DATE = /^\d{4}-\d{2}-\d{2}$/
const URL = /^[a-z][a-z0-9+.-]*:\/\/\S+$/i
const KEY_VALUE = /^([a-z][\w-]*):(\S+)$/i
// Keys the file format owns; such a tag stays in the title.
const OWN_KEYS = /^(id|ref|parent|title|status|state|priority|labels|tags|links|created|updated|completed)$/i

const dateOf = (s: string | undefined): number | null => (s && DATE.test(s) && !Number.isNaN(Date.parse(s)) ? Date.parse(s) : null)
const yamlValue = (s: string): string => (/^[\w./-]+$/.test(s) && !/^(null|true|false|yes|no|on|off|none|~)$/i.test(s) ? s : JSON.stringify(s))

function parseLine(line: string): TodoTxtTask | null {
  const words = line.trim().split(/\s+/)
  let i = 0
  const done = words[0] === 'x'
  if (done) i++
  let priority: FileTodo['priority'] = null
  const pri = /^\(([A-Z])\)$/.exec(words[i] ?? '')
  if (pri) {
    priority = pri[1] === 'A' ? 'high' : pri[1] === 'B' ? 'med' : 'low'
    i++
  }
  let doneAt: number | null = null
  let createdAt: number | null = null
  if (done && dateOf(words[i]) !== null) {
    doneAt = dateOf(words[i++])
    if (dateOf(words[i]) !== null) createdAt = dateOf(words[i++])
  } else if (dateOf(words[i]) !== null) createdAt = dateOf(words[i++])
  const title: string[] = []
  const tags: string[] = []
  const links: string[] = []
  const extra: string[] = []
  for (const w of words.slice(i)) {
    const kv = KEY_VALUE.exec(w)
    if (URL.test(w)) links.push(w)
    else if (/^[+@]\S/.test(w)) tags.push(w.slice(1).toLowerCase())
    else if (kv && !OWN_KEYS.test(kv[1]) && !extra.some((e) => e.startsWith(`${kv[1].toLowerCase()}:`)))
      extra.push(`${kv[1].toLowerCase()}: ${yamlValue(kv[2])}`)
    else title.push(w)
  }
  const text = title.join(' ') || links[0] || tags[0]
  if (!text) return null
  return {
    title: text,
    status: done ? 'done' : 'ready',
    priority,
    tags: [...new Set(tags)],
    links: [...new Set(links)],
    createdAt: createdAt ?? 0,
    doneAt,
    ...(extra.length ? { extra: extra.join('\n') } : {})
  }
}

/** One task per non-empty line; `createdAt` is 0 when the line has no date. */
export const parseTodoTxt = (text: string): TodoTxtTask[] => text.split(/\r?\n/).flatMap((l) => (l.trim() ? (parseLine(l) ?? []) : []))

/** A file name from a title: lower-case words joined by `-`. */
export const kebabName = (title: string): string =>
  title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '') || 'task'
