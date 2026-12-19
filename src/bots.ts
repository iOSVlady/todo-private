// Who a to-do is assigned to: its owner, or one of the Orca bots on the computer that keeps the list.

/** `me`, or `bot:<id>`. */
export type Assignee = 'me' | `bot:${string}`
/** `avatar`: an Orca mascot id such as `O1`, null for a picture of its own; `color`: the tile behind it. */
export type Bot = { id: string; name: string; avatar: string | null; color: string | null; paused: boolean }

/** The bots as last listed; shared with the other computer. */
export const BOTS_KEY = 'bots'

/** Orca's own sky blue, for a bot without a colour. */
export const BOT_COLOR = '#b3dbf4'

const record = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

export const parseAssignee = (v: unknown): Assignee | null =>
  v === 'me' ? 'me' : typeof v === 'string' && /^bot:[\w-]{1,80}$/.test(v) ? (v as Assignee) : null

export const botId = (assignee: Assignee | null): string | null => (assignee?.startsWith('bot:') ? assignee.slice(4) : null)

export function parseBots(value: unknown): Bot[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((v): Bot[] => {
    const r = record(v)
    if (typeof r.id !== 'string' || !parseAssignee(`bot:${r.id}`) || typeof r.name !== 'string' || !r.name) return []
    return [
      {
        id: r.id,
        name: r.name,
        avatar: typeof r.avatar === 'string' && /^[A-Z]\d$/.test(r.avatar) ? r.avatar : null,
        color: typeof r.color === 'string' && /^#[0-9a-f]{6}$/i.test(r.color) ? r.color : null,
        paused: r.paused === true
      }
    ]
  })
}

/** Joins `orca bot list --json` with the bots' own `bot.json` files, which hold the picture; a bot without a file lives on another computer. */
export function joinBots(listed: unknown, files: readonly unknown[]): Bot[] {
  const own = new Map(files.map((f) => [record(f).id, record(f)]))
  const rows = record(record(listed).result).bots
  return parseBots(
    (Array.isArray(rows) ? rows : []).flatMap((row) => {
      const { id, name, paused } = record(row)
      const file = own.get(id)
      if (!file) return []
      const avatar = typeof file.avatar === 'string' ? (/^mascot:(\w+)$/.exec(file.avatar)?.[1] ?? null) : null
      return [{ id, name, paused, avatar, color: file.avatarColor ?? null }]
    })
  )
}

/** The bot a `workspace.list` id works for, from `orca worktree ps --json`: its own home or a copy it opened. */
export function botOfWorkspace(answer: unknown, workspaceId: string, bots: readonly Bot[]): Assignee | null {
  const rows = record(record(answer).result).worktrees
  const key = workspaceId.replace(/^identity:/, '')
  for (const row of Array.isArray(rows) ? rows.map(record) : []) {
    if (record(row.identity).key !== key && row.worktreeId !== key) continue
    return typeof row.bot === 'string' ? assigneeNamed(`bot:${row.bot}`, bots) : null
  }
  return null
}

/** An agent may name a bot: `Bob` or `bot:Bob` becomes its id. Null when nobody matches. */
export function assigneeNamed(text: string, bots: readonly Bot[]): Assignee | null {
  const name = text.trim().replace(/^bot:/i, '').toLowerCase()
  if (name === 'me' || name === 'owner') return 'me'
  const bot = bots.find((b) => b.id.toLowerCase() === name || b.name.toLowerCase() === name)
  return bot ? `bot:${bot.id}` : null
}
