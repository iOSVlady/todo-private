// Pure HTML builders for the panel and the board; app.ts wires the events.
import {
  counts,
  parseScope,
  isDone,
  matchesStatus,
  parentOf,
  priorityCounts,
  sessionKey,
  STATUS_NAME,
  STATUSES,
  subProgress,
  TAG_COLORS,
  repoLabel,
  scopesOf,
  tagColor,
  todoChecklist,
  progressNow,
  unanswered,
  visibleTodos,
  parseSort,
  SORTS,
  type Sort,
  type AgentState,
  type Filter,
  type Priority,
  type PriorityFilter,
  type ReviewSide,
  type Session,
  type Status,
  type TagColor,
  type TextField,
  type Scope,
  type Todo
} from '../model'
import { botId, type Assignee, type Bot } from '../bots'
import type { FolderSuggestion } from '../folders'
import { CONFIG_FILE } from '../offers'
import { folderOwner, isConnected, projectColors, type Project, type ProjectInfo } from '../projects'
import { TODO_DIR, type FileTodo, type FolderStatus, type RefreshSummary } from '../todofile'
import { linkIcon, linkChip } from './links'
import { esc, renderMarkdown } from './markdown'

export { esc }

type Colors = Readonly<Record<string, TagColor>>

export const PRIORITY_NAME: Record<Priority | 'none', string> = {
  high: 'High',
  med: 'Medium',
  low: 'Low',
  none: 'No priority'
}

export const PRIORITY_COLOR: Record<Priority, TagColor> = { high: 'red', med: 'orange', low: 'blue' }
export const STATUS_COLOR: Record<Status, TagColor> = {
  backlog: 'gray',
  ready: 'blue',
  doing: 'yellow',
  pending: 'orange',
  review: 'purple',
  done: 'green'
}

export function ago(at: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d ago`
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/** `#a #b` or `a, b` → lower-cased tags, each once. */
export const parseTagInput = (text: string): string[] => [
  ...new Set(text.split(/[\s,]+/).map((t) => t.replace(/^#+/, '').toLowerCase()).filter(Boolean))
]

const CHECK_ICON = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.6 6.3 5 8.6l4.4-5"/></svg>'
const X_ICON = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3.5 3.5l5 5m0-5-5 5"/></svg>'
const icon16 = (paths: string): string => `<svg viewBox="0 0 16 16" aria-hidden="true">${paths}</svg>`
export const COPY = icon16('<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 3.5v-.5a1 1 0 0 0-1-1H3a1 1 0 0 0-1 1v6.5a1 1 0 0 0 1 1h.5"/>')
/** The check a copy button shows once it has copied. */
export const COPIED = icon16('<path d="M3.5 8.4 6.6 11.5 12.5 4.8"/>')

/** A copy's outcome while its feedback shows. */
export type Copied = 'ok' | 'failed' | null

/** Its idle label and its "Copied" share one place and crossfade; `label` is trusted HTML. */
export function copyButton(action: string, className: string, title: string, label: string, copied: Copied): string {
  const state = copied === 'ok' ? ' is-copied' : copied === 'failed' ? ' is-failed' : ''
  const done = copied === 'failed' ? 'Copy failed' : `${COPIED}Copied`
  return `<button class="${className} copy-btn${state}" type="button" data-action="${action}" title="${esc(title)}" aria-label="${esc(title)}"><span class="copy-idle">${label}</span><span class="copy-done" aria-hidden="true">${done}</span></button>`
}

/** The to-do's address in the details; a click copies it. */
export const refChipHtml = (ref: string, copied: Copied): string =>
  ref ? copyButton('copy-ref', 'ref-chip', `Copy ${ref}`, esc(ref), copied) : ''

const refHtml = (todo: Todo, className: string): string => (todo.ref ? `<span class="${className}">${esc(todo.ref)}</span>` : '')

/** One drawing for every status; app.css shows its ring, pie, fill and tick per data-status. */
const STATUS_ICON =
  '<svg viewBox="0 0 14 14" aria-hidden="true"><circle class="s-ring" cx="7" cy="7" r="6" pathLength="24"/><circle class="s-pie" cx="7" cy="7" r="1.75" pathLength="100" transform="rotate(-90 7 7)"/><circle class="s-fill" cx="7" cy="7" r="6.6"/><path class="s-tick" d="M4.5 7.2 6.2 8.8 9.6 5.3" pathLength="1"/></svg>'

/** Minutes as `45 min`, `2 h 5 min` or `3 d 4 h`. */
export function minutesText(minutes: number): string {
  const m = Math.round(Math.abs(minutes))
  if (m < 1) return '<1 min'
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60)
  if (h < 24) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`
  return h % 24 ? `${Math.floor(h / 24)} d ${h % 24} h` : `${Math.floor(h / 24)} d`
}

/** Done share of a to-do in progress: the bot's report, else its checklist. */
const doingPercent = (todo: Todo, now: number): number | null =>
  todo.status === 'doing' && todo.progress ? progressNow(todo.progress, now, todoChecklist(todo)).percent : null

/** A bar and the clock at the bottom of a card in progress: how long it runs and how long it may still take. */
export function etaHtml(todo: Todo, now: number): string {
  if (todo.status !== 'doing' || !todo.progress) return ''
  const { percent, spent, left } = progressNow(todo.progress, now, todoChecklist(todo))
  const over = left !== null && left < 0
  const parts = [
    percent === null ? '' : `<span class="eta-pc">${Math.round(percent)}%</span>`,
    `<span>${esc(minutesText(spent))} in</span>`,
    left === null ? '' : over ? `<span class="eta-left is-over">${esc(minutesText(left))} over</span>` : `<span class="eta-left">~${esc(minutesText(left))} left</span>`
  ].filter(Boolean)
  const step = todo.progress.step
  const title = [step ? `Now: ${step}` : '', `Started ${new Date(todo.progress.startedAt).toLocaleString()}`, `Last report ${minutesText((now - todo.progress.at) / 60_000)} ago`].filter(Boolean).join('\n')
  const bar = percent === null ? '<div class="eta-bar is-unknown"><i></i></div>' : `<div class="eta-bar${over ? ' is-over' : ''}"><i style="width:${Math.max(2, Math.round(percent))}%"></i></div>`
  return `<div class="card-eta" title="${esc(title)}">${bar}<div class="eta-text">${parts.join('<span class="eta-dot">·</span>')}</div>${step ? `<p class="eta-step">${esc(step)}</p>` : ''}</div>`
}

/** The only control on a row or card that changes status. */
function statusIcon(todo: Todo, now = Date.now()): string {
  const pc = doingPercent(todo, now)
  const pie = pc === null ? '' : ` style="--pie:${Math.max(8, Math.round(pc))}"`
  const state = isDone(todo) ? 'true' : todo.status === 'doing' || todo.status === 'pending' || todo.status === 'review' ? 'mixed' : 'false'
  return `<button class="status-icon" type="button" role="checkbox" aria-checked="${state}" data-status="${esc(todo.status)}"${pie} aria-label="${esc(todo.title)}" title="${esc(STATUS_NAME[todo.status])}: click to mark ${isDone(todo) ? 'ready' : 'done'}" data-action="toggle" data-id="${esc(todo.id)}">${STATUS_ICON}</button>`
}

export const labelHtml = (tag: string, colors: Colors): string =>
  `<span class="label" data-color="${esc(tagColor(tag, colors))}">${esc(tag)}</span>`

export const priorityChip = (priority: Priority | null): string =>
  priority
    ? `<span class="chip" data-color="${esc(PRIORITY_COLOR[priority])}">${esc(PRIORITY_NAME[priority])}</span>`
    : '<span class="chip-none">—</span>'

export function progressHtml(todo: Todo): string {
  const { done, total } = todoChecklist(todo)
  if (total === 0) return ''
  return `<span class="progress${done === total ? ' is-complete' : ''}" title="${done} of ${total} checklist items done">${CHECK_ICON}${done}/${total}</span>`
}

/** Sub-issues done of all, after a small branch mark (the checklist count has a tick); empty without sub-issues. */
export function subChipHtml(progress: { done: number; total: number }): string {
  const { done, total } = progress
  if (total === 0) return ''
  return `<span class="sub-chip${done === total ? ' is-complete' : ''}" title="${done} of ${total} sub-issues done">${SUB_MARK}${done}/${total}</span>`
}

/** A list tree: a parent line and two indented children off its spine. */
const SUB_MARK = icon16('<path d="M3 3.5h10M5.5 3.5v9M5.5 8H13M5.5 12.5H13"/>')

/** `↳ WEB-12` on a sub-issue's row or card, with the parent's title as its tooltip. */
export const parentLabelHtml = (parent: Todo | null): string =>
  parent ? `<span class="parent-label" title="Sub-issue of ${esc(parent.title)}">↳ ${esc(parent.ref || parent.title)}</span>` : ''

/** What a row or card shows of its parent and sub-issues. */
type Family = { parent: Todo | null; subs: { done: number; total: number } }
const familyOf = (all: readonly Todo[], todo: Todo): Family => ({ parent: parentOf(all, todo), subs: subProgress(all, todo.id) })

/** Whether `id` can become a sub-issue of `parentId`: one level deep, never itself. */
export function canNest(todos: readonly Todo[], id: string, parentId: string): boolean {
  const child = todos.find((t) => t.id === id)
  const parent = todos.find((t) => t.id === parentId)
  if (!child || !parent || id === parentId) return false
  return parent.parentId === null && child.parentId !== parentId && !todos.some((t) => t.parentId === id)
}

const labelsHtml = (todo: Todo, colors: Colors): string =>
  todo.tags.length ? `<span class="labels">${todo.tags.map((t) => labelHtml(t, colors)).join('')}</span>` : ''

function linksHtml(todo: Todo, max: number): string {
  if (todo.links.length === 0) return ''
  const shown = todo.links.slice(0, max).map((href) => linkChip(href, 'short')).join('')
  const more = todo.links.length - max
  return `<span class="links">${shown}${more > 0 ? `<span class="more" title="${more} more in the details">+${more}</span>` : ''}</span>`
}

/** A small rounded square, so a project never reads as a label; `colors`: lower-case project → its colour. */
export const projectMark = (name: string, colors: Colors = {}): string =>
  `<span class="project" data-color="${esc(tagColor(name.toLowerCase(), colors))}"><span class="dot"></span></span>`

export const projectChip = (name: string, colors: Colors = {}): string =>
  `<span class="project" data-color="${esc(tagColor(name.toLowerCase(), colors))}" title="Project: ${esc(name)}"><span class="dot"></span>${esc(name)}</span>`

/** Whose name an assignee is, as the interface says it. */
export function assigneeName(assignee: Assignee, bots: readonly Bot[]): string {
  return assignee === 'me' ? 'You' : (bots.find((b) => b.id === botId(assignee))?.name ?? 'Removed bot')
}

/** The owner's picture or the bot's own one from Orca; a bot with an uploaded picture shows its first letter. */
export function avatarHtml(assignee: Assignee, bots: readonly Bot[], titled = true): string {
  const name = esc(assigneeName(assignee, bots))
  const label = titled ? ` role="img" aria-label="Assigned to ${name}" title="${name}"` : ' aria-hidden="true"'
  if (assignee === 'me') return `<span class="avatar" data-avatar="me"${label}></span>`
  const bot = bots.find((b) => b.id === botId(assignee))
  if (!bot?.avatar) return `<span class="avatar is-letter"${label}>${esc(bot ? [...bot.name][0].toUpperCase() : '?')}</span>`
  return `<span class="avatar" data-avatar="${esc(bot.avatar)}"${bot.color ? ` data-tile="${esc(bot.color.slice(1).toLowerCase())}"` : ''}${label}></span>`
}

export const NOBODY = 'nobody'
export const assigneeItems = (bots: readonly Bot[]): MenuItem[] => [
  { value: 'me', label: 'You', mark: avatarHtml('me', bots, false) },
  ...bots.map((b) => ({ value: `bot:${b.id}`, label: b.name, group: 'Bots', mark: avatarHtml(`bot:${b.id}`, bots, false), ...(b.paused ? { hint: 'Paused' } : {}) })),
  { value: NOBODY, label: 'Nobody', mark: '<span class="avatar is-none" aria-hidden="true"></span>', divider: true }
]

/** The Assignee row: who does it and, for a bot, the button that writes the to-do into its chat. */
export function detailsAssigneeHtml(todo: Todo, bots: readonly Bot[], menu: { name: string; active: number } | null, handing: boolean, note: SendNote | null): string {
  const { assignee } = todo
  const open = menu?.name === 'assignee'
  const label = assignee ? `${avatarHtml(assignee, bots, false)}${esc(assigneeName(assignee, bots))}` : '<span class="avatar is-none" aria-hidden="true"></span><span class="muted">Nobody</span>'
  const pick = menuHtml('assignee', label, assigneeItems(bots), assignee ?? NOBODY, open, open ? (menu?.active ?? -1) : -1, 'assignee-pick', 'Assignee')
  const bot = bots.find((b) => b.id === botId(assignee))
  const send = bot && !isDone(todo) ? `<button class="start-btn" type="button" data-action="hand-off" data-id="${esc(todo.id)}" title="Write this to-do into ${esc(bot.name)}’s chat"${handing ? ' disabled' : ''}>${SEND_ICON}${handing ? 'Sending…' : `Send to ${esc(bot.name)}`}</button>` : ''
  return `${pick}${send}${noteHtml(note)}`
}

const CHAT_ICON = icon16('<path d="M3 3.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7.5L4.5 14v-2.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1z"/>')

/** A bot waits for the owner's answer: who, and on cards what it wrote. */
function askChip(todo: Todo, bots: readonly Bot[], card: boolean): string {
  const ask = unanswered(todo)
  if (!ask) return ''
  const name = esc(assigneeName(ask.author, bots))
  const title = ` title="${name} waits for your answer: ${esc(ask.text.slice(0, 300))}"`
  if (!card) return `<span class="ask-chip" data-action="open" data-id="${esc(todo.id)}" data-ask${title}>${CHAT_ICON}Answer</span>`
  return `<button class="ask-line" type="button" data-action="open" data-ask data-id="${esc(todo.id)}"${title}>${CHAT_ICON}<span class="ask-text">${esc(ask.text.replace(/\s+/g, ' ').slice(0, 160))}</span><span class="ask-go">Answer</span></button>`
}

const commentCount = (todo: Todo): string =>
  todo.comments.length ? `<span class="comment-count" title="${todo.comments.length} ${todo.comments.length === 1 ? 'comment' : 'comments'}">${CHAT_ICON}${todo.comments.length}</span>` : ''

const EYE_ICON = icon16('<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>')

/** On a card in review: there is something to look at. */
const reviewMark = (todo: Todo): string =>
  todo.review && !isDone(todo) ? `<span class="review-mark" title="Before, after and how to test are inside">${EYE_ICON}To check</span>` : ''

/** Pictures by id: their data URL, or null when they could not be read; absent while loading. */
export type Images = ReadonlyMap<string, string | null>

const still = (html: string): string => html.replace(/data-action="(?!link")[^"]*"/g, 'disabled')

/** Before and after side by side, how it was reproduced, and how to test it; empty when a bot left nothing. */
export function reviewHtml(todo: Todo, bots: readonly Bot[], images: Images, now: number): string {
  const r = todo.review
  if (!r) return ''
  const side = (s: ReviewSide | null, name: 'Before' | 'After', pair: number): string => {
    if (!s) return ''
    const label = `<span class="side-name">${name}</span>`
    const cls = `side is-${name.toLowerCase()}`
    if ('text' in s) return `<div class="${cls}">${label}<div class="side-text md">${still(renderMarkdown(s.text, 'notes'))}</div></div>`
    const src = images.get(s.image)
    const inner = src ? `<img src="${esc(src)}" alt="${name}" />` : `<span class="side-wait">${src === null ? 'Picture not available' : 'Loading…'}</span>`
    return `<div class="${cls}">${label}<button class="side-image" type="button" data-action="review-open" data-value="${pair}:${name.toLowerCase()}" title="Open large"${src ? '' : ' disabled'}>${inner}</button></div>`
  }
  const pairs = r.pairs
    .map((p, i) => `<figure class="pair${p.before && p.after ? '' : ' is-single'}${[p.before, p.after].some((s) => s && 'text' in s) ? ' has-text' : ''}">${p.title ? `<figcaption>${esc(p.title)}</figcaption>` : ''}<div class="sides">${side(p.before, 'Before', i)}${side(p.after, 'After', i)}</div></figure>`)
    .join('')
  const steps = (title: string, text: string): string => (text ? `<h3 class="review-title">${title}</h3><div class="md review-steps">${still(renderMarkdown(text, 'notes'))}</div>` : '')
  const by = r.by ? `${avatarHtml(r.by, bots, false)}${esc(assigneeName(r.by, bots))} · ${ago(r.at, now)}` : ''
  return `<section class="review"><h2 class="review-head">${EYE_ICON}To check<span class="review-by">${by}</span></h2>${steps('How to test', r.test)}${pairs}${steps('How to reproduce', r.repro)}</section>`
}

/** Shows only the to-dos that wait for the owner's answer; hidden while there are none. */
export function askFilterHtml(todos: readonly Todo[], on: boolean): string {
  const n = todos.filter(unanswered).length
  if (n === 0 && !on) return ''
  return `<button class="ask-filter${on ? ' is-on' : ''}" type="button" data-action="ask-filter" aria-pressed="${on}" title="${on ? 'Show all' : 'Show only what waits for your answer'}">${CHAT_ICON}Unanswered<span class="n">${n}</span></button>`
}

/** The comments, oldest first, with a way to settle a question that needs no reply; then what the last send did. */
/** A picture added to the comment being written; `id` once it is uploaded. */
export type Attached = { src: string; id: string | null }

/** The pictures waiting to go with the comment. */
export const attachedHtml = (attached: readonly Attached[]): string =>
  attached.length
    ? `<div class="attached">${attached.map((a, i) => `<span class="attached-item${a.id ? '' : ' is-loading'}"><img src="${esc(a.src)}" alt="Attached picture ${i + 1}" /><button class="label-x" type="button" data-action="attach-remove" data-value="${i}" aria-label="Remove picture">${X_ICON}</button></span>`).join('')}</div>`
    : ''

export function commentsHtml(todo: Todo, bots: readonly Bot[], note: SendNote | null, now: number, images: Images = new Map()): string {
  const ask = unanswered(todo)
  const rows = todo.comments
    .map(
      (c) =>
        `<li class="comment${c === ask ? ' is-ask' : ''}">${avatarHtml(c.author, bots, false)}<div class="comment-body"><p class="comment-head"><strong>${esc(assigneeName(c.author, bots))}</strong><time title="${exactTime(c.at)}">${ago(c.at, now)}</time>${c.via ? `<span class="comment-via">via ${esc(c.via)}</span>` : ''}${c === ask ? '<span class="comment-ask">Waits for your answer</span>' : ''}</p>${c.text ? `<div class="md">${still(renderMarkdown(c.text, 'notes'))}</div>` : ''}${c.images.length ? `<div class="comment-images">${c.images.map((id, i) => { const src = images.get(id); return `<button class="comment-image" type="button" data-action="comment-image" data-value="${esc(c.id)}:${i}" title="Open large"${src ? '' : ' disabled'}>${src ? `<img src="${esc(src)}" alt="Picture ${i + 1}" />` : `<span class="side-wait">${src === null ? 'Not available' : '…'}</span>`}</button>` }).join('')}</div>` : ''}${c === ask ? `<button class="text-btn comment-settle" type="button" data-action="comment-settle" data-id="${esc(todo.id)}">No answer needed</button>` : ''}</div></li>`
    )
    .join('')
  return `<h2 class="d-section">Comments${todo.comments.length ? `<span class="n">${todo.comments.length}</span>` : ''}</h2>${rows ? `<ul class="comments">${rows}</ul>` : ''}${noteHtml(note)}`
}

/** Names of the agents sessions run. */
export const AGENTS = ['omp', 'claude', 'codex', 'opencode', 'cursor'] as const
export type Agent = (typeof AGENTS)[number]
const AGENT_NAME: Record<Agent, string> = { omp: 'omp', claude: 'Claude', codex: 'Codex', opencode: 'OpenCode', cursor: 'Cursor' }
export function agentName(agent: string | null): string {
  const known = AGENTS.find((a) => a === agent)
  return known ? AGENT_NAME[known] : agent || 'Agent'
}

type SessionState = AgentState | 'idle'
const STATE_NAME: Record<SessionState, string> = {
  working: 'Working',
  blocked: 'Blocked',
  waiting: 'Waiting for you',
  done: 'Done',
  idle: 'Not running'
}
const stateOf = (s: Session): SessionState => s.state ?? 'idle'

const whereOf = (w: { workspace: string; branch: string | null }): string =>
  w.branch && w.branch !== w.workspace ? `${w.workspace} · ${w.branch}` : w.workspace

export const agentDot = (s: Session): string => `<span class="agent-dot is-${esc(stateOf(s))}" aria-hidden="true"></span>`

/** The newest session; a span inside a row's title button (clicks still route by data-action), a button on cards. */
export function sessionChip(todo: Todo, tag: 'span' | 'button'): string {
  const s = todo.sessions[0]
  if (!s) return ''
  const type = tag === 'button' ? ' type="button"' : ''
  const title = `${agentName(s.agent)}: ${STATE_NAME[stateOf(s)]} in ${whereOf(s)}. Click to open.`
  return `<${tag} class="session-chip"${type} data-action="session-open" data-id="${esc(todo.id)}" data-key="${esc(sessionKey(s))}" title="${esc(title)}">${agentDot(s)}<span class="session-agent">${esc(agentName(s.agent))}</span>${tag === 'button' ? `<span class="session-state">${esc(stateOf(s) === 'waiting' ? 'Needs you' : STATE_NAME[stateOf(s)])}</span><span class="session-where">${esc(s.workspace)}</span>` : `<span class="session-where">· ${esc(s.workspace)}</span>`}</${tag}>`
}

/** `leaving`: ticked done a moment ago, still shown where it was; `child`: indented under its parent, which the indent names, so no parent label. The parent label and sub-issue chip sit outside the title, so they stay while its chips wrap away. */
function rowHtml(todo: Todo, colors: Colors, showProject: boolean, leaving: boolean, projectColors: Colors, family: Family, child: boolean, bots: readonly Bot[]): string {
  const id = esc(todo.id)
  const name = esc(PRIORITY_NAME[todo.priority ?? 'none'])
  const project = showProject && todo.project ? projectChip(todo.project, projectColors) : ''
  const kin = (child ? '' : parentLabelHtml(family.parent)) + subChipHtml(family.subs)
  return `<div class="row${isDone(todo) ? ' is-done' : ''}${leaving ? ' is-leaving' : ''}${child ? ' is-child' : ''}" draggable="true" data-drag-id="${id}">
  ${statusIcon(todo)}
  <button class="title" type="button" data-action="open" data-id="${id}" title="Open details"><span class="title-text">${esc(todo.title)}</span>${sessionChip(todo, 'span')}${project}${labelsHtml(todo, colors)}${progressHtml(todo)}</button>${askChip(todo, bots, false)}${kin ? `<span class="row-kin" data-action="open" data-id="${id}">${kin}</span>` : ''}${linksHtml(todo, 1)}${refHtml(todo, 'row-ref')}${todo.assignee ? avatarHtml(todo.assignee, bots) : ''}
  <button class="prio" type="button" data-action="cycle" data-id="${id}" aria-label="Priority ${name}, change" title="Priority: ${name} (click to change)"${isDone(todo) ? ' disabled' : ''}>${priorityChip(todo.priority)}</button>
</div>`
}

/** To-dos ticked done a moment ago (id → the status they had) stay in place until app.ts lets them go. */
export type Leaving = ReadonlyMap<string, Status>

/** Places leaving to-dos under the status they had; the others are returned as they are. */
const placed = (todos: readonly Todo[], leaving: Leaving): Todo[] =>
  todos.map((t) => {
    const from = leaving.get(t.id)
    return from && isDone(t) ? { ...t, status: from, doneAt: null } : t
  })

export type Layout = 'list' | 'board'

const LIST_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h.01M2.5 8h.01M2.5 12h.01"/></svg>'
export const BOARD_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="2.5" width="3.5" height="11" rx="1"/><rect x="6.25" y="2.5" width="3.5" height="7" rx="1"/><rect x="10.5" y="2.5" width="3.5" height="9" rx="1"/></svg>'
const REFRESH_ICON = icon16('<path d="M13.5 8a5.5 5.5 0 1 1-5.5-5.5c1.54 0 3.02.61 4.12 1.68L13.5 5.5"/><path d="M13.5 2.5v3h-3"/>')
export const EXPAND_ICON = icon16('<path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9"/>')
const GUIDE_ICON = icon16('<circle cx="8" cy="8" r="6"/><path d="M6.3 6.3a1.75 1.75 0 0 1 3.4.6c0 1.15-1.7 1.5-1.7 2.6"/><path d="M8 11.5h.01"/>')

/** The Refresh button: hidden unless a project is connected to a folder; `busy` spins while it reads them. */
export type Refresh = 'off' | 'idle' | 'busy'

/** Refresh shows only when some project is connected to a folder. */
export const refreshOf = (projects: readonly Project[], busy: boolean): Refresh =>
  projects.some(isConnected) ? (busy ? 'busy' : 'idle') : 'off'

/** Bar and legend order. */
const SUMMARY_ORDER = ['done', 'review', 'pending', 'doing', 'ready', 'backlog'] as const

const GEAR_ICON =
  '<svg class="gear" viewBox="0 0 24 24" aria-hidden="true"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>'

/** Progress: a bar split by status, `n of m done`, and a legend of the non-empty statuses. */
export function summaryHtml(todos: readonly Todo[]): string {
  const n = counts(todos)
  const present = SUMMARY_ORDER.filter((s) => n[s] > 0)
  const segments = present.map((s) => `<span class="seg" data-status="${s}" data-n="${n[s]}"></span>`).join('')
  const percent = n.all ? Math.round((n.done / n.all) * 100) : 0
  const text = n.all ? `${n.done} of ${n.all} done · ${percent}%` : 'Nothing to do yet'
  const legend = present
    .map(
      (s) =>
        `<span class="legend-item" data-status="${s}" title="${n[s]} ${STATUS_NAME[s].toLowerCase()}"><span class="legend-dot" aria-hidden="true"></span>${n[s]}<span class="sr-only"> ${STATUS_NAME[s].toLowerCase()}</span></span>`
    )
    .join('')
  return `<div class="summary">
  <div class="bar" role="progressbar" aria-label="Done" aria-valuemin="0" aria-valuemax="${n.all}" aria-valuenow="${n.done}" aria-valuetext="${n.done} of ${n.all} done">${segments}</div>
  <p class="summary-line"><span>${text}</span>${legend ? `<span class="legend">${legend}</span>` : ''}</p>
</div>`
}

/** `expand`: the panel's button that opens the large view, a tab of its own; `page`: the open page whose button shows on. */
export function headerHtml(
  todos: readonly Todo[],
  appearance: 'light' | 'auto',
  searching: boolean,
  title = '<h1>To-dos</h1>',
  layout: Layout | null = null,
  refresh: Refresh = 'off',
  page: 'settings' | 'guide' | 'connect' | null = null,
  expand = false
): string {
  const themeLabel = appearance === 'light' ? 'Match Orca theme' : 'Always light'
  const themeIcon =
    appearance === 'light'
      ? '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="3"/><path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1"/></svg>'
      : '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13.5 9.6A5.5 5.5 0 0 1 6.4 2.5a5.5 5.5 0 1 0 7.1 7.1z"/></svg>'
  const next = layout === 'list' ? 'board' : 'list'
  const toggleLabel = next === 'board' ? 'Board view' : 'List view'
  const toggle =
    layout === null
      ? ''
      : `\n  <button class="icon-btn" type="button" data-action="layout" data-value="${next}" aria-label="${toggleLabel}" title="${toggleLabel}">${next === 'board' ? BOARD_ICON : LIST_ICON}</button>`
  const large = expand
    ? `\n  <button class="icon-btn expand-btn" type="button" data-action="expand" aria-label="Open large" title="Open large">${EXPAND_ICON}</button>`
    : ''
  const busy = refresh === 'busy'
  const reload =
    refresh === 'off'
      ? ''
      : `\n  <button class="icon-btn refresh${busy ? ' is-busy' : ''}" type="button" data-action="refresh" aria-label="Reload from files" title="Reload the to-dos from connected folders"${busy ? ' aria-busy="true"' : ''}>${REFRESH_ICON}</button>`
  return `<div class="head-text">${title}</div>
<div class="head-actions">${reload}${toggle}${large}
  <button class="icon-btn${searching ? ' is-on' : ''}" type="button" data-action="search" aria-label="Search" title="Search (/)"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg></button>
  <button class="icon-btn theme-btn" type="button" data-action="theme" aria-label="${themeLabel}" title="${themeLabel}">${themeIcon}</button>
  <button class="icon-btn folder-btn${page === 'connect' ? ' is-on' : ''}" type="button" data-action="connect" aria-label="Connect a folder" title="Connect a folder">${FOLDER_ICON}</button>
  <button class="icon-btn guide-btn${page === 'guide' ? ' is-on' : ''}" type="button" data-action="guide" aria-label="Guide" title="Guide">${GUIDE_ICON}</button>
  <button class="icon-btn${page === 'settings' ? ' is-on' : ''}" type="button" data-action="settings" aria-label="Settings" title="Settings">${GEAR_ICON}</button>
</div>
${summaryHtml(todos)}`
}

/** Counts ignore the priority filter. */
export function tabsHtml(todos: readonly Todo[], current: Filter): string {
  const n = counts(todos)
  return (['active', 'backlog', 'done', 'all'] as const)
    .map(
      (f) =>
        `<button class="tab" type="button" role="tab" aria-selected="${f === current}" data-action="filter" data-value="${f}">${f[0].toUpperCase()}${f.slice(1)}<span class="n">${n[f]}</span></button>`
    )
    .join('')
}

/** Empty when no priority filter is on. */
export function filterNoteHtml(shown: number, total: number, priority: PriorityFilter): string {
  if (priority === 'any') return ''
  return `<span>Only <strong>${esc(PRIORITY_NAME[priority])}</strong> · ${shown} of ${total}</span><button class="text-btn" type="button" data-action="clear-priority">Clear filter</button>`
}

export function priorityItems(todos: readonly Todo[], current: Filter): MenuItem[] {
  const inTab = priorityCounts(todos.filter((t) => matchesStatus(t, current)))
  return [
    { value: 'any', label: 'Any priority' },
    ...(['high', 'med', 'low', 'none'] as const).map((p) => ({
      value: p,
      label: PRIORITY_NAME[p],
      hint: String(inTab[p]),
      mark: `<span class="menu-dot" data-color="${esc(p === 'none' ? 'gray' : PRIORITY_COLOR[p])}"></span>`
    }))
  ]
}

/** Counts follow the current tab; a chosen level shows as its pill. */
export function priorityMenuHtml(
  todos: readonly Todo[],
  current: Filter,
  priority: PriorityFilter,
  open: boolean,
  active: number
): string {
  const label =
    priority === 'any'
      ? 'Priority'
      : `<span class="chip" data-color="${esc(priority === 'none' ? 'gray' : PRIORITY_COLOR[priority])}">${esc(PRIORITY_NAME[priority])}</span>`
  return menuHtml('priority', label, priorityItems(todos, current), priority, open, active, `priority${priority === 'any' ? '' : ' is-on'}`, 'Priority filter')
}

export const SORT_NAME: Record<Sort, string> = {
  manual: 'Manual',
  priority: 'Priority',
  asks: 'Unanswered first',
  updated: 'Recently updated',
  newest: 'Newest',
  oldest: 'Oldest'
}

const SORT_ICON = '<svg class="sort-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3v10M2.5 10.5 5 13l2.5-2.5M11 13V3M8.5 5.5 11 3l2.5 2.5"/></svg>'

/** How cards are ordered in each column and group; Manual is the dragged order. */
export function sortMenuHtml(sort: Sort, open: boolean, active: number): string {
  const items: MenuItem[] = SORTS.map((s) => ({ value: s, label: SORT_NAME[s], ...(s === 'manual' ? { hint: 'drag to order' } : {}) }))
  const label = `${SORT_ICON}${sort === 'manual' ? 'Sort' : esc(SORT_NAME[sort])}`
  return menuHtml('sort', label, items, sort, open, active, `sort${sort === 'manual' ? '' : ' is-on'}`, 'Sort')
}

const empty = (title: string, hint: string, more = ''): string =>
  `<div class="empty"><p class="empty-title">${esc(title)}</p><p class="empty-hint">${esc(hint)}</p>${more}</div>`

/** Grouped by status once there is more than one; each group is a drop zone. `nested`: shown sub-issues sit under their shown parent instead of in their own group; `all`: every to-do, for parents out of scope. */
export function listHtml(
  todos: readonly Todo[],
  current: Filter,
  query: string,
  priority: PriorityFilter,
  colors: Colors,
  showProject = true,
  leaving: Leaving = new Map(),
  projectColors: Colors = {},
  nested = false,
  all: readonly Todo[] = todos,
  connect: string | null = null,
  bots: readonly Bot[] = [],
  sort: Sort = 'manual'
): string {
  const shown = visibleTodos(placed(todos, leaving), current, query, priority, sort)
  if (shown.length === 0) {
    const q = query.trim()
    if (q) return empty('No matches', `Nothing matches “${q}”.`)
    if (priority !== 'any') {
      const what = priority === 'none' ? 'without a priority' : `with ${PRIORITY_NAME[priority]} priority`
      return empty(`No to-dos ${what}`, 'Clear the filter to see the rest.')
    }
    // A focused project with no to-dos at all, not yet connected, offers a folder.
    const offer =
      connect && todos.length === 0
        ? `<p class="empty-hint empty-connect">Keep this project's to-dos in a repo? <button class="link-btn" type="button" data-action="connect" data-tag="${esc(connect)}">Connect a folder</button></p>`
        : ''
    if (current === 'done') return empty('Nothing done yet', 'Finished to-dos show up here.', offer)
    if (current === 'backlog') return empty('Backlog is empty', 'Ideas and later work wait here until they are ready.', offer)
    return empty('All clear', 'Add one above — try “Fix login #auth !high +project”.', offer)
  }
  const byId = new Map(todos.map((t) => [t.id, t]))
  const shownIds = new Set(shown.map((t) => t.id))
  // Nested: each top row brings its shown sub-issues along, and the group counts them all.
  const groups = (['review', 'pending', 'doing', 'ready', 'backlog', 'done'] as const)
    .map((status) => ({
      status,
      items: shown
        .filter((t) => t.status === status && !(nested && t.parentId !== null && shownIds.has(t.parentId)))
        .flatMap((t) => [{ t, child: false }, ...(nested ? shown.filter((c) => c.parentId === t.id).map((c) => ({ t: c, child: true })) : [])])
    }))
    .filter((g) => g.items.length > 0)
  const titled = groups.length > 1
  const row = (t: Todo, child: boolean): string => {
    const real = byId.get(t.id) ?? t
    return rowHtml(real, colors, showProject, real !== t, projectColors, familyOf(all, real), child, bots)
  }
  return groups
    .map((g) => {
      const rows = g.items.map((i) => row(i.t, i.child))
      return `${titled ? `<div class="group" data-color="${esc(STATUS_COLOR[g.status])}"><span class="dot"></span>${esc(STATUS_NAME[g.status])}<span class="n">${g.items.length}</span></div>` : ''}<div class="group-items" data-drop-status="${esc(g.status)}">${rows.join('')}</div>`
    })
    .join('')
}

/** Priority as three bars, filled up to its level. */
const priorityBars = (p: Priority): string => {
  const level = { low: 1, med: 2, high: 3 }[p]
  const bars = [1, 2, 3].map((n) => `<rect class="${n <= level ? 'is-on' : ''}" x="${n * 4 - 2}" y="${12 - n * 3}" width="2.5" height="${n * 3 + 1}" rx="1"/>`).join('')
  return `<span class="card-prio is-${p}" title="Priority: ${esc(PRIORITY_NAME[p])}"><svg viewBox="0 0 16 16" aria-hidden="true">${bars}</svg><span class="sr-only">${esc(PRIORITY_NAME[p])} priority</span></span>`
}

/** An agent on it waits for an answer. */
const needsYou = (todo: Todo): boolean => !isDone(todo) && (todo.sessions[0]?.state === 'waiting' || todo.sessions[0]?.state === 'blocked')

/** Status, address and priority; the title; parent, project and labels; progress, sub-issues and links; the agent session on its own line. */
function cardHtml(todo: Todo, colors: Colors, showProject: boolean, leaving: boolean, projectColors: Colors, family: Family, bots: readonly Bot[], now: number): string {
  const id = esc(todo.id)
  const meta = [
    parentLabelHtml(family.parent),
    showProject && todo.project ? projectChip(todo.project, projectColors) : '',
    labelsHtml(todo, colors),
    progressHtml(todo),
    subChipHtml(family.subs),
    reviewMark(todo),
    commentCount(todo),
    linksHtml(todo, 2)
  ].join('')
  const who = (todo.priority ? priorityBars(todo.priority) : '') + (todo.assignee ? avatarHtml(todo.assignee, bots) : '')
  const foot = askChip(todo, bots, true) + sessionChip(todo, 'button')
  return `<article class="card${isDone(todo) ? ' is-done' : ''}${needsYou(todo) || unanswered(todo) ? ' needs-you' : ''}${leaving ? ' is-leaving' : ''}" draggable="true" data-drag-id="${id}" data-action="open" data-id="${id}" tabindex="0">
  <div class="card-head">${statusIcon(todo, now)}${refHtml(todo, 'card-ref')}${who ? `<span class="card-who">${who}</span>` : ''}</div><p class="card-title"><span>${esc(todo.title)}</span></p>${meta ? `<div class="card-meta">${meta}</div>` : ''}${etaHtml(todo, now)}${foot ? `<div class="card-foot">${foot}</div>` : ''}
</article>`
}

export function boardHtml(
  todos: readonly Todo[],
  query: string,
  priority: PriorityFilter,
  colors: Colors,
  showProject = true,
  leaving: Leaving = new Map(),
  projectColors: Colors = {},
  all: readonly Todo[] = todos,
  bots: readonly Bot[] = [],
  now = Date.now(),
  sort: Sort = 'manual'
): string {
  const shown = visibleTodos(placed(todos, leaving), 'all', query, priority, sort)
  const byId = new Map(todos.map((t) => [t.id, t]))
  return STATUSES.map((status) => {
    const items = shown.filter((t) => t.status === status)
    const cards = items.map((t) => {
      const real = byId.get(t.id) ?? t
      return cardHtml(real, colors, showProject, real !== t, projectColors, familyOf(all, real), bots, now)
    })
    return `<section class="column" aria-label="${esc(STATUS_NAME[status])}">
  <header class="column-head" data-color="${esc(STATUS_COLOR[status])}"><span class="dot"></span>${esc(STATUS_NAME[status])}<span class="n">${items.length}</span></header>
  <div class="column-items" data-drop-status="${esc(status)}">${cards.join('') || '<p class="column-empty">Drop here</p>'}</div>
</section>`
  }).join('')
}

const WORKSPACE_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="3" width="12" height="10" rx="2"/><path d="m5 6.5 1.75 1.5L5 9.5M8.5 10H11"/></svg>'
const NO_PROJECT_MARK = '<span class="project is-none"><span class="dot"></span></span>'

/** The focus menu's last item, which opens the Manage projects page. */
export const MANAGE_PROJECTS = 'manage-projects'
/** The focus menu's item that follows the workspace open in Orca. */
export const FOLLOW_WORKSPACE = 'follow'
const FOLLOW_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="4"/><circle cx="8" cy="8" r="1"/><path d="M8 1.5V4M8 12v2.5M1.5 8H4M12 8h2.5"/></svg>'

/** A focus menu pick: Follow workspace keeps the fixed scope underneath; any other pick is the new fixed scope. */
export const pickScope = (value: string): { follow: true } | { follow: false; scope: Scope } =>
  value === FOLLOW_WORKSPACE ? { follow: true } : { follow: false, scope: parseScope(value) }

/** Each item leads with its mark and shows its open count; `records` adds projects without to-dos and their colours. */
export function scopeItems(todos: readonly Todo[], scope: Scope, records: readonly Project[] = []): MenuItem[] {
  const { projects, repos, workspaces, noProject } = scopesOf(todos, records)
  const colors = projectColors(records)
  const projectItems: MenuItem[] = projects.map((p) => ({
    value: `project:${p.name}`,
    label: p.name,
    group: 'Projects',
    hint: String(p.open),
    mark: projectMark(p.name, colors)
  }))
  // Keep the focused scope listed after its last to-do is gone.
  if (scope.startsWith('project:') && !projectItems.some((i) => i.value === scope)) {
    const name = scope.slice('project:'.length)
    projectItems.push({ value: scope, label: name, group: 'Projects', hint: '0', mark: projectMark(name, colors) })
  }
  if (projectItems.length) projectItems.push({ value: 'none', label: 'No project', group: 'Projects', hint: String(noProject), mark: NO_PROJECT_MARK })
  const repoMark = linkIcon('repo')
  const linkedRepos = new Set(records.flatMap((p) => (p.repo ? [p.repo.toLowerCase()] : [])))
  const repoItem = (name: string, open: number): MenuItem => ({
    value: `repo:${name}`,
    label: repoLabel(name),
    group: 'Repositories',
    hint: String(open),
    mark: repoMark,
    ...(repoLabel(name) !== name ? { title: name } : {})
  })
  // A repo that only done to-dos link to drops out, unless a project links it or it is in focus.
  const repoItems: MenuItem[] = repos
    .filter((r) => r.open > 0 || linkedRepos.has(r.name.toLowerCase()) || scope === `repo:${r.name}`)
    .map((r) => repoItem(r.name, r.open))
  if (scope.startsWith('repo:') && !repoItems.some((i) => i.value === scope)) repoItems.push(repoItem(scope.slice('repo:'.length), 0))
  const workspaceItems: MenuItem[] = workspaces.map((w) => ({
    value: `workspace:${w.id}`,
    label: w.name,
    group: 'Workspaces',
    hint: String(w.open),
    mark: WORKSPACE_ICON
  }))
  if (scope.startsWith('workspace:') && !workspaceItems.some((i) => i.value === scope)) {
    workspaceItems.push({ value: scope, label: 'Workspace', group: 'Workspaces', hint: '0', mark: WORKSPACE_ICON })
  }
  const open = todos.filter((t) => !isDone(t)).length
  return [
    { value: 'all', label: 'All work', hint: String(open) },
    { value: FOLLOW_WORKSPACE, label: 'Follow workspace', hint: 'the open repo', mark: FOLLOW_ICON },
    ...projectItems,
    ...repoItems,
    ...workspaceItems,
    { value: MANAGE_PROJECTS, label: 'Manage projects…', divider: true }
  ]
}

/** `follow`: `scope` is the one the open workspace gives, shown with the follow mark. */
export function scopePickerHtml(todos: readonly Todo[], scope: Scope, open = false, active = -1, records: readonly Project[] = [], follow = false): string {
  const items = scopeItems(todos, scope, records)
  const label = esc(items.find((i) => i.value === scope)?.label ?? (scope === 'none' ? 'No project' : 'All work'))
  const ariaLabel = 'Focus on a project, repository or workspace'
  if (!follow) return menuHtml('scope', label, items, scope, open, active, 'scope', ariaLabel)
  const labelHtml = `<span class="scope-name">${label}</span><span class="follow-mark">${FOLLOW_ICON}</span>`
  return menuHtml('scope', labelHtml, items, FOLLOW_WORKSPACE, open, active, 'scope is-following', ariaLabel, '', 'Follows the open workspace')
}

/** Persisted view preferences; `tabLayout` is the large view's own, so switching it leaves the panel alone; `follow`: the focus follows the open workspace over `scope`. */
export type Ui = { filter: Filter; appearance: 'light' | 'auto'; scope: Scope; follow: boolean; layout: Layout; tabLayout: Layout; agent: Agent; subs: SubsMode; sort: Sort; size: DetailsSize }

export function parseUi(value: unknown): Ui {
  const r = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
  return {
    filter: r.filter === 'backlog' || r.filter === 'done' || r.filter === 'all' ? r.filter : 'active',
    appearance: r.appearance === 'light' ? 'light' : 'auto',
    scope: parseScope(r.scope),
    follow: r.follow === true,
    layout: r.layout === 'board' ? 'board' : 'list',
    tabLayout: r.tabLayout === 'list' ? 'list' : 'board',
    agent: AGENTS.find((a) => a === r.agent) ?? 'omp',
    subs: r.subs === 'parent' ? 'parent' : 'status',
    sort: parseSort(r.sort),
    size: r.size === 'side' || r.size === 'full' ? r.size : 'center'
  }
}

/** `mark`: trusted HTML before the label, a dot or an icon; `divider`: a hairline above it; `danger`: a destructive action. */
export type MenuItem = { value: string; label: string; group?: string; hint?: string; mark?: string; title?: string; divider?: boolean; danger?: boolean }

const CHEVRON_ICON = '<svg class="menu-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m5 6.5 3 3 3-3"/></svg>'
const TICK_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5 6.5 11.5 12.5 5"/></svg>'

/** A floating listbox; `active` is the keyboard-highlighted index, -1 for none; `empty` shows when there are no items. Once one item has a mark, every item gets a mark slot so labels line up. */
export function menuListHtml(name: string, items: readonly MenuItem[], current: string, active: number, empty = ''): string {
  let group: string | undefined
  const marked = items.some((i) => i.mark)
  const rows = items.map((item, i) => {
    const heading = item.group && item.group !== group ? `<div class="menu-group" role="presentation">${esc(item.group)}</div>` : ''
    group = item.group
    const on = item.value === current
    const mark = marked ? `<span class="menu-mark" aria-hidden="true">${item.mark ?? ''}</span>` : ''
    const hint = item.hint ? `<span class="menu-hint">${esc(item.hint)}</span>` : ''
    const divider = item.divider && i > 0 ? '<div class="menu-sep" role="separator"></div>' : ''
    const title = item.title ? ` title="${esc(item.title)}"` : ''
    return `${heading}${divider}<button class="menu-item${i === active ? ' is-active' : ''}${item.danger ? ' is-danger' : ''}" type="button" role="option" tabindex="-1" aria-selected="${on}" data-action="menu-pick" data-menu="${esc(name)}" data-value="${esc(item.value)}"${title}><span class="menu-tick">${on ? TICK_ICON : ''}</span>${mark}<span class="menu-label">${esc(item.label)}</span>${hint}</button>`
  })
  if (rows.length === 0 && empty) return `<div class="menu-list" role="listbox"><div class="menu-empty">${esc(empty)}</div></div>`
  return `<div class="menu-list" role="listbox">${rows.join('')}</div>`
}

/** A trigger button and, when open, its list. Clicks: `menu` (toggle, value = name) and `menu-pick` (data-menu, data-value). */
export function menuHtml(
  name: string,
  labelHtml: string,
  items: readonly MenuItem[],
  current: string,
  open: boolean,
  active: number,
  className = '',
  ariaLabel = '',
  empty = '',
  title = ''
): string {
  const n = esc(name)
  const aria = ariaLabel ? ` aria-label="${esc(ariaLabel)}"` : ''
  const tip = title ? ` title="${esc(title)}"` : ''
  return `<div class="menu${className ? ` ${className}` : ''}" data-menu="${n}"><button class="menu-button" type="button" data-action="menu" data-value="${n}" aria-haspopup="listbox" aria-expanded="${open}"${aria}${tip}><span class="menu-button-label">${labelHtml}</span>${CHEVRON_ICON}</button>${open ? menuListHtml(name, items, current, active, empty) : ''}</div>`
}

export type FootView = {
  done: number
  clearing: boolean
  /** To-dos in the No project scope, where Delete all shows. */
  none?: number
  confirmingNone?: boolean
}

export function footHtml(v: FootView): string {
  const none = v.none ?? 0
  if (v.clearing && v.done > 0) {
    return `<span class="confirm-text">Delete ${v.done} done ${v.done === 1 ? 'to-do' : 'to-dos'}?</span>
<span class="confirm-actions"><button class="text-btn" type="button" data-action="clear-cancel">Cancel</button><button class="text-btn danger" type="button" data-action="clear-confirm">Delete</button></span>`
  }
  if (v.confirmingNone && none > 0) {
    return `<span class="confirm-text">Delete all ${none} ${none === 1 ? 'to-do' : 'to-dos'}?</span>
<span class="confirm-actions"><button class="text-btn" type="button" data-action="delete-none-cancel">Cancel</button><button class="text-btn danger" type="button" data-action="delete-none-confirm">Delete</button></span>`
  }
  const counts: string[] = []
  const actions: string[] = []
  if (v.done > 0) {
    counts.push(`${v.done} done`)
    actions.push(`<button class="text-btn" type="button" data-action="clear">Clear done</button>`)
  }
  if (none > 0) {
    counts.push(`${none} in No project`)
    actions.push(`<button class="text-btn" type="button" data-action="delete-none">Delete all</button>`)
  }
  return counts.length ? `<span class="muted">${counts.join(' · ')}</span><span class="foot-actions">${actions.join('')}</span>` : ''
}

/** Where a card opens on the board: a side panel, a window in the middle, or the whole screen. */
export type DetailsSize = 'side' | 'center' | 'full'

const SIZE_ICONS: [DetailsSize, string, string][] = [
  ['side', 'Side panel', '<rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M9.5 3v10"/>'],
  ['center', 'Window in the middle', '<rect x="2" y="3" width="12" height="10" rx="1.5"/><rect x="5" y="5.5" width="6" height="5" rx="0.8"/>'],
  ['full', 'Full screen', '<path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/>']
]

export const sizeSwitchHtml = (size: DetailsSize): string =>
  `<span class="d-size" role="radiogroup" aria-label="Open cards as">${SIZE_ICONS.map(([s, name, path]) => `<button class="icon-btn${s === size ? ' is-on' : ''}" type="button" role="radio" aria-checked="${s === size}" data-action="details-size" data-value="${s}" aria-label="${name}" title="${name}"><svg viewBox="0 0 16 16" aria-hidden="true">${path}</svg></button>`).join('')}</span>`

/** app.ts fills in the editable parts. */
export function detailsHtml(todo: Todo, mode: 'panel' | 'board'): string {
  const nav =
    mode === 'panel'
      ? '<button class="back" type="button" data-action="close" title="Back to the list (Esc)"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5"/></svg>To-dos</button>'
      : '<button class="icon-btn close" type="button" data-action="close" aria-label="Close" title="Close (Esc)"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8"/></svg></button>'
  return `<div class="d-nav">${nav}<span id="d-ref" class="d-ref"></span>${mode === 'board' ? '<span id="d-size"></span>' : ''}</div>
<textarea id="d-title" class="d-title" aria-label="Title" maxlength="300" rows="1" spellcheck="false">${esc(todo.title)}</textarea>
<div id="d-sync" class="d-sync"></div>
<div id="d-description" class="md-field" data-field="description"></div>
<section id="d-subs-wrap" class="d-subs"><div id="d-subs"></div><label class="sub-add">${PLUS_ICON}<input id="d-sub-add" class="tag-add" placeholder="Add sub-issue" maxlength="300" autocomplete="off" aria-label="Add a sub-issue" /></label></section>
<div class="props">
  <div class="prop"><span class="prop-name">Status</span><span class="prop-value chips" id="d-status" role="radiogroup" aria-label="Status"></span></div>
  <div class="prop"><span class="prop-name">Priority</span><span class="prop-value chips" id="d-priority" role="radiogroup" aria-label="Priority"></span></div>
  <div class="prop"><span class="prop-name">Assignee</span><span class="prop-value assignee-edit" id="d-assignee"></span></div>
  <div class="prop"><span class="prop-name">Project</span><span class="prop-value project-edit"><span id="d-project-dot"></span><input id="d-project" class="tag-add project-input" autocomplete="off" role="combobox" aria-autocomplete="list" aria-label="Project" placeholder="Add to a project" maxlength="60" /><span id="d-project-menu" class="project-menu"></span></span></div>
  <div class="prop" id="d-parent-row"><span class="prop-name">Parent</span><span class="prop-value parent-edit"><span id="d-parent" class="parent-value"></span><input id="d-parent-find" class="tag-add parent-input" autocomplete="off" role="combobox" aria-autocomplete="list" aria-label="Make sub-issue of" placeholder="Make sub-issue of…" maxlength="60" /><span id="d-parent-menu" class="project-menu"></span></span></div>
  <div class="prop prop-top"><span class="prop-name">Labels</span><span class="prop-value labels-edit"><span id="d-labels" class="labels"></span><input id="d-tag-add" class="tag-add" aria-label="Add a label" placeholder="Add label" maxlength="40" /></span></div>
  <div id="d-palette"></div>
  <div class="prop prop-top"><span class="prop-name">Links</span><span class="prop-value links-edit"><span id="d-links" class="links"></span><input id="d-link-add" class="tag-add link-add" aria-label="Add a link" placeholder="Paste a link or owner/repo#123" /></span></div>
  <div class="prop prop-top"><span class="prop-name">Sessions</span><div class="prop-value agent-edit" id="d-agent"></div></div>
  <div class="prop" id="d-file-row" hidden><span class="prop-name">File</span><span class="prop-value file-edit" id="d-file"></span></div>
  <div id="d-dates"></div>
</div>
<div id="d-review"></div>
<section class="d-notes d-comments"><div id="d-comments"></div><div id="d-attached"></div><div class="comment-new"><textarea id="d-comment" class="comment-field" rows="1" maxlength="4000" placeholder="Write a comment or paste a picture…" aria-label="Write a comment"></textarea><button class="icon-btn attach-btn" type="button" data-action="attach" aria-label="Add a picture" title="Add a picture; you can also paste or drop one">${icon16('<rect x="2" y="3" width="12" height="10" rx="1.5"/><circle cx="6" cy="6.5" r="1.2"/><path d="m2.5 12 3.5-3.5 2.5 2.5 2-2 3 3"/>')}</button><input id="d-attach-file" type="file" accept="image/*" multiple hidden /><button class="start-btn" type="button" data-action="comment-send" data-id="${esc(todo.id)}" title="Enter; Shift+Enter starts a new line">Comment</button></div></section>
<section class="d-notes"><h2 class="d-section">Notes</h2><div id="d-notes" class="md-field" data-field="notes"></div></section>
<div class="d-foot"><button class="text-btn danger" type="button" data-action="delete" data-id="${esc(todo.id)}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/></svg>Delete to-do</button></div>`
}

export function detailsStatusHtml(todo: Todo): string {
  return STATUSES.map((s) => {
    const on = todo.status === s
    return `<button class="chip${on ? '' : ' is-off'}" type="button" role="radio" aria-checked="${on}" data-color="${STATUS_COLOR[s]}" data-action="set-status" data-value="${s}">${STATUS_NAME[s]}</button>`
  }).join('')
}

export function detailsPriorityHtml(todo: Todo): string {
  return (['high', 'med', 'low', 'none'] as const)
    .map((p) => {
      const on = (todo.priority ?? 'none') === p
      const color = p === 'none' ? 'gray' : PRIORITY_COLOR[p]
      return `<button class="chip${on ? '' : ' is-off'}" type="button" role="radio" aria-checked="${on}" data-color="${color}" data-action="set-priority" data-value="${p}">${p === 'none' ? 'None' : PRIORITY_NAME[p]}</button>`
    })
    .join('')
}

/** `promote`: each checklist item gets a button that turns it into a sub-issue. */
export function markdownViewHtml(field: TextField, markdown: string, promote = false): string {
  const prompt = field === 'description' ? 'Add a description…' : 'Add notes…'
  if (!markdown.trim()) {
    return `<button class="md-empty" type="button" data-action="edit-field" data-field="${field}">${prompt}</button>`
  }
  const html = renderMarkdown(markdown, field)
  const body = promote
    ? html.replace(
        /(<li class="md-task[^>]*>[\s\S]*?data-index="(\d+)"[\s\S]*?)<\/li>/g,
        (_, item: string, index: string) =>
          `${item}<button class="promote" type="button" data-action="promote-item" data-field="${field}" data-index="${index}" aria-label="Turn into sub-issue" title="Turn into sub-issue">${SUB_ICON}</button></li>`
      )
    : html
  return `<div class="md" data-action="edit-field" data-field="${field}" title="Click to edit">${body}</div>`
}

const SUB_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 3v5.5a2 2 0 0 0 2 2h6.5M10 8l2.5 2.5L10 13"/></svg>'

/** The Sub-issues section of a parent's details: a count, each child with its status icon, and a quiet note once all are done; empty without sub-issues. */
export function subIssuesHtml(todo: Todo, children: readonly Todo[]): string {
  if (children.length === 0) return ''
  const done = children.filter(isDone).length
  const n = `<span class="n">${done}/${children.length}</span>`
  const allDone = done === children.length && !isDone(todo) ? '<span class="subs-done">All sub-issues done</span>' : ''
  const rows = children
    .map(
      (c) =>
        `<div class="sub-row${isDone(c) ? ' is-done' : ''}">${statusIcon(c)}<button class="sub-title" type="button" data-action="open" data-id="${esc(c.id)}" title="Open ${esc(c.title)}"><span class="title-text">${esc(c.title)}</span></button>${refHtml(c, 'row-ref')}</div>`
    )
    .join('')
  return `<h2 class="d-section subs-head">Sub-issues${n}${allDone}</h2><div class="sub-list">${rows}</div>`
}

/** The Parent property: the parent's address and title, which open it, and × to detach. */
export const parentLinkHtml = (parent: Todo): string =>
  `<button class="parent-link" type="button" data-action="open" data-id="${esc(parent.id)}" title="Open ${esc(parent.title)}">${parent.ref ? `<span class="parent-ref">${esc(parent.ref)}</span>` : ''}<span class="parent-title">${esc(parent.title)}</span></button><button class="label-x" type="button" data-action="parent-detach" aria-label="Detach from ${esc(parent.ref || parent.title)}" title="Detach">${X_ICON}</button>`

/** Open to-dos `todo` can become a sub-issue of, narrowed by `typed` (title or address). */
export function parentItems(todos: readonly Todo[], todo: Todo, typed: string): MenuItem[] {
  const q = typed.trim().toLowerCase()
  return todos
    .filter((t) => !isDone(t) && canNest(todos, todo.id, t.id) && (!q || t.title.toLowerCase().includes(q) || t.ref.toLowerCase().includes(q)))
    .slice(0, 50)
    .map((t) => ({ value: t.id, label: t.title, ...(t.ref ? { hint: t.ref } : {}) }))
}

export function detailsLinksHtml(todo: Todo): string {
  return todo.links
    .map(
      (href) =>
        `<span class="link-item">${linkChip(href, 'full')}<button class="label-x" type="button" data-action="link-remove" data-href="${esc(href)}" aria-label="Remove link">${X_ICON}</button></span>`
    )
    .join('')
}

export function detailsLabelsHtml(todo: Todo, colors: Colors, paletteFor: string | null): string {
  return todo.tags
    .map((tag) => {
      const t = esc(tag)
      return `<span class="label${paletteFor === tag ? ' is-picking' : ''}" data-color="${esc(tagColor(tag, colors))}"><button class="label-name" type="button" data-action="tag-palette" data-tag="${t}" title="Change colour">${t}</button><button class="label-x" type="button" data-action="tag-remove" data-tag="${t}" aria-label="Remove label ${t}">${X_ICON}</button></span>`
    })
    .join('')
}

/** Swatches for a label, or for a project with `action` = `project-color`. */
export function paletteHtml(tag: string, current: TagColor, action = 'tag-color'): string {
  const swatches = TAG_COLORS.map(
    (c) =>
      `<button class="swatch${c === current ? ' is-on' : ''}" type="button" data-color="${c}" data-action="${action}" data-tag="${esc(tag)}" data-value="${c}" aria-label="${c}" title="${c}"></button>`
  ).join('')
  return `<div class="palette" role="group" aria-label="Colour for ${esc(tag)}">${swatches}</div>`
}

const BACK_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5"/></svg>'
const CLOSE_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8"/></svg>'
const NEXT_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 3.5 4.5 4.5L6 12.5"/></svg>'
const DOTS_ICON = '<svg class="dots" viewBox="0 0 16 16" aria-hidden="true"><circle cx="3.5" cy="8" r="0.9"/><circle cx="8" cy="8" r="0.9"/><circle cx="12.5" cy="8" r="0.9"/></svg>'
const PLUS_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg>'
const PENCIL_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10.6 3.4a1.4 1.4 0 0 1 2 2L6 12l-2.5.5L4 10z"/></svg>'
const TRASH_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/></svg>'

/** A page's way out: back to the list, or to the page it came from (Settings, Projects); the board's drawer also closes. */
export function pageNavHtml(mode: 'panel' | 'board', from: 'Settings' | 'Projects' | null): string {
  const back = from
    ? `<button class="back" type="button" data-action="page-back" title="Back to ${from} (Esc)">${BACK_ICON}${from}</button>`
    : mode === 'panel'
      ? `<button class="back" type="button" data-action="close" title="Back to the list (Esc)">${BACK_ICON}To-dos</button>`
      : ''
  const close = mode === 'board' ? `<button class="icon-btn close" type="button" data-action="close" aria-label="Close" title="Close (Esc)">${CLOSE_ICON}</button>` : ''
  return `<div class="d-nav">${back}${close}</div>`
}

/** Where sub-issues show in the list: their own status group, or under their parent. */
export type SubsMode = 'status' | 'parent'
export type SettingsView = { notes: boolean; projects: number; subs?: SubsMode; appearance?: 'light' | 'auto'; folder?: string | null; version?: VersionView; sync?: { label: string; online: boolean } | null }

/** The Version row: the shipped version, null until read. */
export type VersionView = { version: string | null }

export function versionHtml(v: VersionView): string {
  return `<div class="setting setting-version">
    <span class="setting-text"><span class="setting-name">Version</span><span class="setting-hint">${v.version ? `v${esc(v.version)} · ` : ''}Private copy: to-dos stay on your own computers</span></span>
  </div>`
}

/** One row per setting: its name, a one-line hint and its control. */
export function settingsHtml(s: SettingsView, nav: string): string {
  const subs = s.subs ?? 'status'
  const subModes = (['status', 'parent'] as const)
    .map(
      (m) =>
        `<button class="segment" type="button" role="radio" aria-checked="${subs === m}" data-action="set-subs" data-value="${m}">${m === 'status' ? 'In their status' : 'Under their parent'}</button>`
    )
    .join('')
  // The same state as the header's theme toggle, which a narrow panel hides.
  const appearance = s.appearance ?? 'auto'
  const themes = (['auto', 'light'] as const)
    .map(
      (m) =>
        `<button class="segment" type="button" role="radio" aria-checked="${appearance === m}" data-action="set-theme" data-value="${m}">${m === 'auto' ? 'Match Orca' : 'Light'}</button>`
    )
    .join('')
  return `${nav}
<h1 class="page-title">Settings</h1>
<div class="settings">
  <div class="setting">
    <span class="setting-text"><span class="setting-name" id="s-notes">Notes pane</span><span class="setting-hint">Quick notes and .md files under the to-dos.</span></span>
    <button class="switch" type="button" role="switch" aria-checked="${s.notes}" aria-labelledby="s-notes" data-action="set-notes"><span class="switch-knob"></span></button>
  </div>
  <div class="setting">
    <span class="setting-text"><span class="setting-name" id="s-subs">Sub-issues</span><span class="setting-hint">Where sub-issues show in the list.</span></span>
    <span class="segmented is-wide" role="radiogroup" aria-labelledby="s-subs" data-value="${subs}">${subModes}</span>
  </div>
  <div class="setting">
    <span class="setting-text"><span class="setting-name" id="s-theme">Theme</span><span class="setting-hint">Light or dark for this panel.</span></span>
    <span class="segmented" role="radiogroup" aria-labelledby="s-theme" data-value="${appearance}">${themes}</span>
  </div>
  <div class="setting">
    <span class="setting-text"><span class="setting-name" id="s-folder-name">Default folder</span><span class="setting-hint">Repos with this folder are offered to connect.</span></span>
    <input id="s-folder" class="setting-input" value="${esc(s.folder ?? '')}" placeholder="agent/todos" maxlength="200" autocomplete="off" spellcheck="false" aria-labelledby="s-folder-name" />
  </div>
  <button class="setting setting-link" type="button" data-action="open-projects">
    <span class="setting-text"><span class="setting-name">Projects</span><span class="setting-hint">Names, colours, repos and folders.</span></span>
    <span class="setting-value">${s.projects}${NEXT_ICON}</span>
  </button>
  <button class="setting setting-link" type="button" data-action="guide">
    <span class="setting-text"><span class="setting-name">Guide</span><span class="setting-hint">How it works, and instructions for your agent.</span></span>
    <span class="setting-value">${NEXT_ICON}</span>
  </button>
  ${s.sync ? `<div class="setting">
    <span class="setting-text"><span class="setting-name">Sync</span><span class="setting-hint">${s.sync.online ? `One list with ${esc(s.sync.label)}.` : `${esc(s.sync.label)} is not reachable: read-only until it is back.`}</span></span>
    <span class="setting-value">${s.sync.online ? 'Connected' : 'Offline'}</span>
  </div>` : ''}
  ${versionHtml(s.version ?? { version: null })}
</div>`
}

export const projectsPageHtml = (nav: string): string =>
  `${nav}\n<div class="page-head"><h1 class="page-title">Projects</h1><button class="text-btn page-action" type="button" data-action="connect">${FOLDER_ICON}Connect folder</button></div>\n<div id="p-rows" class="proj-list"></div>\n<div id="p-add" class="proj-new"></div>`

/** The menu name of a project's row. */
export const projectMenu = (name: string): string => `proj:${name}`

/** A project's ⋯ menu. */
export const projectActions = (p: Project): MenuItem[] => [
  { value: 'rename', label: 'Rename', mark: PENCIL_ICON },
  { value: 'prefix', label: 'Prefix…' },
  { value: 'color', label: 'Colour', mark: `<span class="menu-dot" data-color="${esc(p.color)}"></span>` },
  { value: 'repo', label: 'Repository', mark: linkIcon('repo'), hint: p.repo ? repoLabel(p.repo) : 'None' },
  { value: 'folder', label: 'Folder', mark: FOLDER_ICON, hint: p.folder ?? 'In Kanso' },
  ...(isConnected(p) ? [{ value: 'disconnect', label: 'Disconnect folder', mark: UNLINK_ICON }] : []),
  { value: 'delete', label: 'Delete', mark: TRASH_ICON, danger: true, divider: true }
]

const FOLDER_ICON = icon16('<path d="M2 4.5a1 1 0 0 1 1-1h3.2l1.5 1.5H13a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z"/>')
const UNLINK_ICON = icon16('<path d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2-2a2.6 2.6 0 0 0-1.4-4.4M9.2 6.8a2.6 2.6 0 0 0-3.7 0l-2 2a2.6 2.6 0 0 0 1.4 4.4M3 3l10 10"/>')

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

/** What a suggested folder holds: `12 to-dos`, `1 list · 12 to-dos`, `8 files · 3 need converting`, `19 files` when only some were read, or `Empty — new folder`. */
export function folderHint(s: FolderSuggestion): string {
  if (s.files === 0) return 'Empty — new folder'
  if (s.sampled !== undefined) return s.convert > 0 ? `${plural(s.files, 'file')} · some need converting` : plural(s.files, 'file')
  const converting = s.convert > 0 ? `${s.convert} need${s.convert === 1 ? 's' : ''} converting` : ''
  if (s.lists) return [plural(s.lists, 'list'), plural(s.todos, 'to-do'), converting].filter(Boolean).join(' · ')
  if (converting) return `${plural(s.files, 'file')} · ${converting}`
  return plural(s.todos, 'to-do')
}

/** The `projects.folders` suggestions; malformed entries are dropped, missing counts are 0. */
export function parseSuggestions(value: unknown): FolderSuggestion[] {
  if (!Array.isArray(value)) return []
  const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
  return value.flatMap((v: unknown): FolderSuggestion[] => {
    const s: Record<string, unknown> = typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {}
    if (typeof s.path !== 'string') return []
    const [files, todos, kanso, convert] = [s.files, s.todos, s.kanso, s.convert].map((n) => (isNum(n) ? n : 0))
    return [{ path: s.path, files, todos, kanso, convert, ...(isNum(s.lists) ? { lists: s.lists } : {}), ...(isNum(s.sampled) ? { sampled: s.sampled } : {}) }]
  })
}

/** A repo whose declared (or default) folder can be connected in one click. */
export type Offer = { repo: string; folder: string; project: string; source: 'config' | 'default' }

/** One quiet line over the list: `2 repos keep to-dos in agent/todos · Connect · ×`; nothing without offers. */
export function offersBarHtml(offers: readonly Offer[], busy = false): string {
  if (offers.length === 0) return ''
  const folders = new Set(offers.map((o) => o.folder))
  const where = folders.size === 1 ? `to-dos in ${offers[0].folder}` : 'to-do folders'
  const text = offers.length === 1 ? `${repoLabel(offers[0].repo)} keeps ${where}` : `${offers.length} repos keep ${where}`
  const title = offers.map((o) => `${repoLabel(o.repo)}/${o.folder} → ${o.project}`).join('\n')
  return `<div class="offers" role="status"><span class="offers-text" title="${esc(title)}">${esc(text)}</span><span class="offers-sep" aria-hidden="true">·</span><button class="link-btn offers-connect" type="button" data-action="offers-connect"${busy ? ' disabled' : ''}>${busy ? 'Connecting…' : 'Connect'}</button><span class="offers-sep" aria-hidden="true">·</span><button class="offers-dismiss" type="button" data-action="offers-dismiss" aria-label="Dismiss" title="Don't offer ${offers.length === 1 ? 'it' : 'these'} again"${busy ? ' disabled' : ''}>×</button></div>`
}

/** A connected folder's problem, with the project it belongs to. */
export type ProblemEntry = FolderStatus['problems'][number] & { project: string }

const problemWhere = (p: { file: string; line?: number }): string => (p.line ? `${p.file}:${p.line}` : p.file)
const isWarning = (p: { level?: 'error' | 'warning' }): boolean => p.level === 'warning'
const CODE_SPAN = /`([^`\n]+)`/
/** A problem message, escaped, each `…` span as inline code; an unpaired backtick stays as text. */
const messageHtml = (text: string): string =>
  text
    .split(CODE_SPAN)
    .map((part, i) => (i % 2 ? `<code class="msg-code">${esc(part)}</code>` : esc(part)))
    .join('')
/** The same message for a tooltip: plain text, without the backticks. */
const messageText = (text: string): string => text.split(CODE_SPAN).join('')

/** What problems say in a few words: `2 lines not read · 1 file not read · 1 warning`; an error without a line counts its file. */
function problemCounts(problems: readonly { file: string; level?: 'error' | 'warning'; line?: number }[]): string[] {
  const errors = problems.filter((p) => !isWarning(p))
  const lines = errors.filter((p) => p.line).length
  const files = new Set(errors.filter((p) => !p.line).map((p) => p.file)).size
  const warnings = problems.length - errors.length
  return [lines ? `${plural(lines, 'line')} not read` : '', files ? `${plural(files, 'file')} not read` : '', warnings ? plural(warnings, 'warning') : ''].filter(Boolean)
}

/** One quiet line under the offers bar: `todo-list.md: 2 lines not read · 1 warning · Show`; Show lists `file:line — message` with Open. Nothing without problems. */
export function problemsBarHtml(problems: readonly ProblemEntry[], open = false): string {
  if (problems.length === 0) return ''
  const files = new Set(problems.map((p) => `${p.project.toLowerCase()}\n${p.file}`))
  const text = `${files.size === 1 ? `${problems[0].file}: ` : ''}${problemCounts(problems).join(' · ')}`
  const rows = problems.map((p) => `${problemWhere(p)} — ${messageText(p.error)}`)
  const toggle = `<button class="link-btn problems-show" type="button" data-action="problems-show" aria-expanded="${open}">${open ? 'Hide' : 'Show'}</button>`
  const head = `<div class="problems-head"><span class="problems-text" title="${esc(rows.join('\n'))}">${esc(text)}</span><span class="offers-sep" aria-hidden="true">·</span>${toggle}</div>`
  if (!open) return `<div class="problems" role="status">${head}</div>`
  const list = problems
    .map((p) => {
      const where = problemWhere(p)
      return `<li class="problem-row${isWarning(p) ? ' is-warning' : ''}"><span class="problem-where" title="${esc(`${p.project}: ${where}`)}">${esc(where)}</span><span class="problem-msg" title="${esc(messageText(p.error))}">— ${messageHtml(p.error)}</span><button class="link-btn problem-open" type="button" data-action="problem-open" data-tag="${esc(p.project)}" data-value="${esc(p.file)}">Open</button></li>`
    })
    .join('')
  return `<div class="problems is-open" role="status">${head}<ul class="problem-list">${list}</ul></div>`
}

/** A small line per problem naming the to-do's address: `Line 12 in todo-list.md: parent WEB-99 not found`. */
export function detailsProblemHtml(todo: Todo, problems: readonly FolderStatus['problems'][number][]): string {
  if (!todo.ref) return ''
  const ref = todo.ref.toUpperCase()
  return problems
    .filter((p) => p.ref?.toUpperCase() === ref)
    .map((p) => {
      const where = `${p.line ? `Line ${p.line} in ${p.file}` : `In ${p.file}`}: `
      return `<p class="d-problem${isWarning(p) ? ' is-warning' : ''}" title="${esc(where + messageText(p.error))}">${esc(where)}${messageHtml(p.error)}</p>`
    })
    .join('')
}

/** How the unsaved edit names each field, as the details rows do; text fields only say they changed. */
const EDIT_PART: Partial<Record<keyof FileTodo, (m: FileTodo) => string>> = {
  title: (m) => `title “${m.title}”`,
  status: (m) => `status ${STATUS_NAME[m.status]}`,
  priority: (m) => `priority ${PRIORITY_NAME[m.priority ?? 'none']}`,
  tags: (m) => (m.tags.length ? `labels ${m.tags.join(', ')}` : 'no labels'),
  links: () => 'links changed',
  parent: (m) => (m.parent ? `parent ${m.parent}` : 'no parent'),
  description: () => 'description changed',
  notes: () => 'notes changed'
}

/** The edit the write pass skipped because the file changed, and what it was (`fields`, from `mine`): Use mine writes it, Keep file drops it. */
export function conflictNoticeHtml(id: string, conflict: { file: string; mine: FileTodo; fields?: readonly (keyof FileTodo)[] } | null): string {
  if (!conflict) return ''
  const i = esc(id)
  const parts = [...new Set(conflict.fields ?? [])].flatMap((f) => {
    const part = EDIT_PART[f]
    return part ? [`<span class="conflict-part${f === 'title' ? ' is-title' : ''}">${esc(part(conflict.mine))}</span>`] : []
  })
  const edit = parts.length ? `<span class="conflict-edit"><span class="conflict-lead">Your edit:</span>${parts.join('<span class="offers-sep" aria-hidden="true">·</span>')}</span>` : ''
  return `<div class="d-conflict" role="alert"><span class="conflict-body"><span class="conflict-text" title="${esc(conflict.file)}">Changed in the file while you were editing; your edit was not saved.</span>${edit}</span><span class="conflict-actions"><button class="link-btn" type="button" data-action="conflict-mine" data-id="${i}">Use mine</button><button class="link-btn" type="button" data-action="conflict-file" data-id="${i}">Keep file</button></span></div>`
}

/** The Connect page's menus, and the picks that are not a project, repo or folder. */
export const CONNECT_PROJECT = 'connect-project'
export const CONNECT_REPO = 'connect-repo'
export const CONNECT_FOLDER = 'connect-folder'
export const CONNECT_AGENT = 'connect-agent'
export const NEW_PROJECT = '+new'
export const OTHER_FOLDER = '+other'
export const COPY_PROMPT = '+copy'

/** The project the page opens on: the one it was opened for, else the focused one. */
export function connectProjectFor(projects: readonly Project[], opened: string | null, scope: string): Project | null {
  const name = (opened ?? (scope.startsWith('project:') ? scope.slice('project:'.length) : '')).toLowerCase()
  return (name && projects.find((p) => p.name.toLowerCase() === name)) || null
}

/** The repo the page opens on: the opened-for or focused project's linked repo, else none. */
export const connectRepoFor = (p: Project | null): string | null => p?.repo ?? null

/** The project for the chosen repo: the one linked to it, else the opened-for one when it has no repo yet; null means a new project named after the repo. */
export function connectProjectPick(projects: readonly Project[], repo: string | null, opened: Project | null): Project | null {
  const linked = repo ? projects.find((p) => p.repo?.toLowerCase() === repo.toLowerCase()) : undefined
  return linked ?? (opened && !opened.repo ? opened : null)
}

/** The name a new project for the repo gets. */
export const connectNewName = (repo: string): string => repoLabel(repo)

/** The project's own folder in that repo, else the best suggestion with to-dos, else the default; null while scanning. */
export function connectFolderFor(p: Project | null, repo: string | null, suggestions: readonly FolderSuggestion[] | null): string | null {
  if (p?.folder && repo && p.repo?.toLowerCase() === repo.toLowerCase()) return p.folder
  if (suggestions === null) return null
  return suggestions.find((s) => s.todos > 0)?.path ?? TODO_DIR
}

export const connectProjectItems = (projects: readonly Project[]): MenuItem[] => [
  ...projects.map((p) => ({ value: p.name, label: p.name, mark: `<span class="menu-dot" data-color="${esc(p.color)}"></span>` })),
  { value: NEW_PROJECT, label: 'New project…', mark: PLUS_ICON, divider: true }
]

/** Let an agent set it up: the running agents, then Copy prompt. */
export const connectAgentItems = (running: readonly RunningAgent[]): MenuItem[] => [
  ...runningItems(running),
  { value: COPY_PROMPT, label: 'Copy prompt', mark: COPY, divider: true }
]

/** The repos open in Orca; one linked to another project names it. */
export function connectRepoItems(repos: readonly string[], p: Project | null, all: readonly Project[]): MenuItem[] {
  const names = [...new Map(repos.map((r) => [r.toLowerCase(), r])).values()]
  return names.map((name) => {
    const owner = all.find((o) => o.name !== p?.name && o.repo?.toLowerCase() === name.toLowerCase())
    return { value: name, label: repoLabel(name), ...(repoLabel(name) !== name ? { title: name } : {}), ...(owner ? { hint: owner.name } : {}) }
  })
}

/** The suggestions with what they hold (one held by another project names it), the picked folder when not suggested, then Other folder…; empty while scanning. */
export function connectFolderItems(suggestions: readonly FolderSuggestion[] | null, picked: string | null, p: Project | null, repo: string | null, all: readonly Project[]): MenuItem[] {
  if (suggestions === null) return []
  const list = picked && !suggestions.some((s) => s.path === picked) ? [{ path: picked, files: 0, todos: 0, kanso: 0, convert: 0 }, ...suggestions] : suggestions
  const sameRepo = Boolean(repo && p?.repo?.toLowerCase() === repo.toLowerCase())
  return [
    ...list.map((s) => {
      const owner = repo ? folderOwner(all, repo, s.path, p ?? undefined) : undefined
      return { value: s.path, label: s.path, title: s.path, hint: owner ? owner.name : sameRepo && p?.folder === s.path ? 'Connected' : folderHint(s) }
    }),
    { value: OTHER_FOLDER, label: 'Other folder…', divider: true }
  ]
}

/** What Connect read: `Read 12 to-dos · wrote 3 to-dos · 2 files need converting`. */
export function connectResultLine(read: RefreshSummary, written: number): string {
  const n = read.added + read.updated
  const bad = read.errors.length
  return [
    n ? `Read ${plural(n, 'to-do')}` : 'Connected',
    written ? `wrote ${plural(written, 'to-do')}` : '',
    bad ? `${plural(bad, 'file')} need${bad === 1 ? 's' : ''} converting` : ''
  ]
    .filter(Boolean)
    .join(' · ')
}

/** The Connect page's state; null lists are still loading, `project` carries its folder status once connected. */
export type ConnectView = {
  projects: readonly Project[]
  project: ProjectInfo | null
  naming: boolean
  repo: string | null
  repos: readonly string[] | null
  folder: string | null
  suggestions: readonly FolderSuggestion[] | null
  /** Why the folder scan failed; the row offers Retry. */
  scanError: string | null
  /** The project Connect creates when none is picked: the repo's label. */
  newProject: string | null
  otherField: boolean
  menu: { name: string; active: number } | null
  running: readonly RunningAgent[] | null
  busy: 'connect' | 'setup' | null
  result: { read: RefreshSummary; written: number } | null
  convert: ConvertView | null
  note: SendNote | null
}

const stepHtml = (name: string, hint: string, control: string, error = false): string =>
  `<div class="setting connect-step"><span class="setting-text"><span class="setting-name">${name}</span><span class="setting-hint${error ? ' is-error' : ''}"${error ? ' role="alert"' : ''}>${esc(hint)}</span></span><span class="connect-control">${control}</span></div>`

/** One line on what a connected folder is, then Repo, Folder and Project, then Connect and Let an agent set it up; after Connect, what it read, files to convert and Done. */
export function connectPageHtml(v: ConnectView, nav: string): string {
  const lead = `<p class="connect-lead">Each <code>.md</code> file in the folder is one to-do; Private Todo keeps them in sync. <button class="link-btn" type="button" data-action="guide-files">How it works</button></p>`
  const note = v.note ? `<p class="send-note${v.note.error ? ' is-error' : ''}${v.note.leaving ? ' is-leaving' : ''}" role="status">${esc(v.note.text)}</p>` : ''
  const head = `${nav}\n<h1 class="page-title">Connect a folder</h1>\n${lead}`
  if (v.result) {
    // The block counts what this connect read, like the line above it; read errors are whole files.
    const problems = v.result.read.errors.map((e) => ({ level: 'error' as const, ...e }))
    const read = v.project ? { ...v.project, sync: { state: 'ok' as const, files: 0, problems, at: 0 } } : null
    const status = read ? `<div class="connect-status">${projectStatusHtml(read, v.convert, null, false)}</div>` : ''
    return `${head}\n<p class="connect-result" role="status">${esc(connectResultLine(v.result.read, v.result.written))}</p>${status}${note}\n<div class="connect-actions"><button class="start-btn" type="button" data-action="connect-done">Done</button></div>`
  }
  const open = (name: string): boolean => v.menu?.name === name
  const active = (name: string): number => (v.menu?.name === name ? v.menu.active : -1)
  const p = v.project
  const repo = menuHtml(
    CONNECT_REPO,
    v.repo ? esc(repoLabel(v.repo)) : 'Choose a repo',
    connectRepoItems(v.repos ?? [], p, v.projects),
    v.repo ?? '',
    open(CONNECT_REPO),
    active(CONNECT_REPO),
    'connect-pick',
    'Repo',
    v.repos === null ? 'Loading…' : 'No repos open in Orca'
  )
  const scanning = Boolean(v.repo) && v.suggestions === null && !v.scanError
  // No repo: a disabled Folder; a failed scan: its message and Retry.
  const folder = !v.repo
    ? `<div class="menu connect-pick" data-menu="${CONNECT_FOLDER}"><button class="menu-button" type="button" disabled aria-label="Folder"><span class="menu-button-label">Choose a repo first</span>${CHEVRON_ICON}</button></div>`
    : v.scanError && !v.folder
      ? `<button class="text-btn connect-retry" type="button" data-action="connect-retry">Retry</button>`
      : v.otherField
        ? `<input id="c-folder" class="proj-input" value="${esc(v.folder ?? TODO_DIR)}" maxlength="200" autocomplete="off" spellcheck="false" aria-label="Folder" />`
        : menuHtml(
            CONNECT_FOLDER,
            v.folder ? esc(v.folder) : scanning ? 'Scanning…' : 'Choose',
            connectFolderItems(v.suggestions ?? (v.scanError ? [] : null), v.folder, p, v.repo, v.projects),
            v.folder ?? '',
            open(CONNECT_FOLDER),
            active(CONNECT_FOLDER),
            'connect-pick',
            'Folder',
            'Scanning…'
          )
  const project = v.naming
    ? '<input id="c-new" class="proj-input" placeholder="Project name" maxlength="60" autocomplete="off" spellcheck="false" aria-label="New project name" />'
    : menuHtml(
        CONNECT_PROJECT,
        p ? esc(p.name) : v.newProject ? `New project: ${esc(v.newProject)}` : 'Choose a project',
        connectProjectItems(v.projects),
        p?.name ?? '',
        open(CONNECT_PROJECT),
        active(CONNECT_PROJECT),
        'connect-pick',
        'Project'
      )
  const folderText = v.repo && v.scanError ? v.scanError : 'Each .md file here is one to-do.'
  const ready = Boolean((p || v.newProject) && v.repo && v.folder) && !v.busy
  const go = `<button class="start-btn connect-go" type="button" data-action="connect-go"${ready ? '' : ' disabled'}>${v.busy === 'connect' ? 'Connecting…' : 'Connect'}</button>`
  const agents = connectAgentItems(v.running ?? [])
  const agent = ready || v.busy === 'setup'
    ? menuHtml(CONNECT_AGENT, `${SEND_ICON}${v.busy === 'setup' ? 'Sending…' : 'Let an agent set it up'}`, agents, '', open(CONNECT_AGENT), active(CONNECT_AGENT), 'send-pick connect-agent', 'Let an agent set it up')
    : `<div class="menu send-pick connect-agent" data-menu="${CONNECT_AGENT}"><button class="menu-button" type="button" disabled aria-label="Let an agent set it up"><span class="menu-button-label">${SEND_ICON}Let an agent set it up</span>${CHEVRON_ICON}</button></div>`
  return `${head}
<div class="settings connect-steps">${stepHtml('Repo', 'Open in Orca.', repo)}${stepHtml('Folder', folderText, folder, Boolean(v.repo && v.scanError))}${stepHtml('Project', 'Where its to-dos show in Kanso.', project)}</div>
<div class="connect-actions">${go}${agent}</div>${note}`
}

/** A connected to-do's file, repo-relative, with Open; a list item names its list and address (`agent/todos/todo-list.md › GEN-4`), with Open and Move to its own file on a line under it; nothing for a to-do kept only in Kanso. */
export function detailsFileHtml(todo: Todo, project: Project | undefined, file: string | null, list = false): string {
  if (!project?.folder || !isConnected(project) || !file) return ''
  const path = `${project.folder}/${file.slice(file.lastIndexOf('/') + 1)}`
  const id = esc(todo.id)
  if (!list) return `<span class="file-path" title="${esc(path)}"><bdi>${esc(path)}</bdi></span><button class="text-btn file-open" type="button" data-action="file-open" data-id="${id}">Open</button>`
  const shown = todo.ref ? `${path} › ${todo.ref}` : path
  return `<span class="file-path" title="${esc(shown)}"><bdi>${esc(shown)}</bdi></span><span class="file-actions"><button class="link-btn file-open" type="button" data-action="file-open" data-id="${id}">Open</button><button class="link-btn file-move" type="button" data-action="file-move" data-id="${id}">Move to its own file</button></span>`
}

/** The convert block's state: whether it is open, the Send menu (running null while loading) and Copy brief. */
export type ConvertView = {
  open: boolean
  running: readonly RunningAgent[] | null
  active: number | null
  sending: boolean
  copied: Copied
  note: SendNote | null
}

export const CONVERT_MENU = 'convert-send'

/** A todo.txt import in Manage projects: the file being imported, and the confirmation after. */
export type ImportView = { busy: string | null; note: SendNote | null }

/** One quiet line per todo.txt not yet imported: `todo.txt · 3 tasks  Import`. */
export function importLinesHtml(p: ProjectInfo, imp: ImportView | null): string {
  const tag = esc(p.name)
  const lines = (p.sync?.imports ?? [])
    .map((i) => {
      const busy = imp?.busy === i.file
      const action = `<button class="link-btn proj-import-btn" type="button" data-action="project-import" data-tag="${tag}" data-value="${esc(i.file)}"${imp?.busy ? ' disabled' : ''}>${busy ? 'Importing…' : 'Import'}</button>`
      return `<div class="proj-status proj-import"><span class="import-file" title="${esc(i.file)}">${esc(i.file)}</span><span class="import-n">· ${plural(i.tasks, 'task')}</span>${action}</div>`
    })
    .join('')
  const note = imp?.note ? `<p class="proj-status send-note${imp.note.leaving ? ' is-leaving' : ''}" role="status">${esc(imp.note.text)}</p>` : ''
  return lines + note
}

/** A connected project's quiet status: todo.txt files to import, then its problems (expanding to the list and its two actions), a missing folder, or a closed repo. */
/** `toggle`: false on the Connect page, whose result line already names the count, so the list shows without its toggle. */
export function projectStatusHtml(p: ProjectInfo, c: ConvertView | null, imp: ImportView | null = null, toggle = true): string {
  const s = p.sync
  if (!isConnected(p) || !s) return ''
  const tag = esc(p.name)
  if (s.state === 'no-repo') return `<div class="proj-status">${esc(repoLabel(p.repo))} is not open in Orca</div>`
  if (s.state === 'no-folder')
    return `<div class="proj-status">Folder not found · <button class="link-btn" type="button" data-action="project-reconnect" data-tag="${tag}">Reconnect</button></div>`
  const imports = importLinesHtml(p, imp)
  if (s.problems.length === 0) return imports
  const open = c?.open ?? false
  // Whole files that could not be read need converting, apart from the repo config and those that only need the list marker; line problems count as lines.
  const listable = new Set(s.problems.filter((f) => f.tasks).map((f) => f.file)).size
  const convert = new Set(s.problems.filter((f) => f.file !== CONFIG_FILE && !f.tasks && !f.line && !isWarning(f)).map((f) => f.file)).size
  const rest = problemCounts(s.problems.filter((f) => f.file === CONFIG_FILE || f.line || isWarning(f)))
  const said = [convert ? `${plural(convert, 'file')} need${convert === 1 ? 's' : ''} converting` : '', ...rest, listable ? `${listable} can be ${listable === 1 ? 'a list' : 'lists'}` : '']
    .filter(Boolean)
    .join(' · ')
  const line = `<button class="link-btn proj-problems" type="button" data-action="project-problems" data-tag="${tag}" aria-expanded="${open}">${said}</button>`
  if (!open || !c) return `${imports}<div class="proj-status">${line}</div>`
  // A checklist file read as several tasks can opt in as a list instead.
  const files = s.problems
    .map((f) => {
      const list = f.tasks ? `<button class="link-btn convert-list" type="button" data-action="make-list" data-tag="${tag}" data-value="${esc(f.file)}">Use as list</button>` : ''
      const where = problemWhere(f)
      return `<li class="convert-file"><span class="convert-name" title="${esc(where)}">${esc(where)}</span><span class="convert-error" title="${esc(messageText(f.error))}">${messageHtml(f.error)}</span>${list}</li>`
    })
    .join('')
  const send = menuHtml(
    CONVERT_MENU,
    `${SEND_ICON}${c.sending ? 'Sending…' : 'Send to agent'}`,
    runningItems(c.running ?? []),
    '',
    c.active !== null,
    c.active ?? -1,
    'send-pick',
    'Send the conversion brief to a running agent',
    c.running === null ? 'Loading…' : 'No agents running'
  )
  const copy = copyButton('copy-convert', 'text-btn copy-handoff', 'Copy the conversion brief for an agent', `${COPY}Copy brief`, c.copied)
  const note = c.note ? `<p class="send-note${c.note.error ? ' is-error' : ''}${c.note.leaving ? ' is-leaving' : ''}" role="status">${esc(c.note.text)}</p>` : ''
  return `${imports}<div class="proj-status is-open">${toggle ? line : ''}<ul class="convert-files">${files}</ul><div class="agent-handoff">${send}${copy}</div>${note}</div>`
}

/** What Repository opens in the same menu: None, then the repos open in Orca (null while loading); one linked elsewhere names its project. */
export function repoItems(p: Project, repos: readonly string[] | null, all: readonly Project[]): MenuItem[] {
  const names = [...new Map([...(repos ?? []), ...(p.repo ? [p.repo] : [])].map((r) => [r.toLowerCase(), r])).values()]
  return [
    { value: 'repo:', label: 'None', group: 'Repository' },
    ...names.map((name) => {
      const owner = all.find((o) => o.name !== p.name && o.repo?.toLowerCase() === name.toLowerCase())
      return { value: `repo:${name}`, label: repoLabel(name), group: 'Repository', ...(repoLabel(name) !== name ? { title: name } : {}), ...(owner ? { hint: owner.name } : {}) }
    })
  ]
}

/** A project's prefix and the number its next new to-do gets. */
export type PrefixView = { prefix: string; next: number }

/** `menu`: the open row menu with its items; `renaming`, `prefixing`, `palette`, `confirming`, `problems`: lower-case project names. */
export type ProjectsView = {
  projects: readonly ProjectInfo[]
  menu: { name: string; active: number; items: readonly MenuItem[]; current: string; empty?: string } | null
  renaming: string | null
  /** The project whose Prefix editor is open. */
  prefixing?: string | null
  palette: string | null
  confirming: string | null
  problems?: string | null
  convert?: ConvertView | null
  /** The project (lower-case) with an import running or just done, and its state. */
  importing?: { name: string; view: ImportView } | null
  /** Each project's prefix by lower-case name; absent for a list that shows no prefix rows. */
  prefixes?: Record<string, PrefixView>
  /** Why a prefix was refused, by lower-case project. */
  prefixErrors?: Record<string, string>
}

/** A project's Prefix editor: the field, its next address, the hint and a refusal. */
function prefixEditorHtml(p: ProjectInfo, info: PrefixView | undefined, error: string | undefined): string {
  const next = `<span class="proj-prefix-next">${info?.prefix ? `Next: ${esc(info.prefix)}-${info.next}` : ''}</span>`
  const problem = error ? `<div class="proj-prefix-error" role="alert">${esc(error)}</div>` : ''
  return `<div class="proj-prefix"><input id="p-prefix" class="proj-prefix-input" value="${esc(info?.prefix ?? '')}" data-tag="${esc(p.name)}" placeholder="Auto" maxlength="6" autocomplete="off" spellcheck="false" autocapitalize="characters" aria-label="Prefix for ${esc(p.name)}" aria-describedby="p-prefix-hint" />${next}</div><div class="proj-prefix-hint" id="p-prefix-hint">New to-dos only; existing keep theirs</div>${problem}`
}

/** A row per project: mark, name, repo or folder, open count and its ⋯ menu, then its status line; or the inline rename, palette or confirm. */
export function projectRowsHtml(v: ProjectsView): string {
  if (v.projects.length === 0) return empty('No projects yet', 'Create one below, or add +name to a to-do.')
  return v.projects
    .map((p) => {
      const key = p.name.toLowerCase()
      const mark = projectMark(p.name, { [key]: p.color })
      if (v.confirming === key) {
        const plural = p.total === 1 ? '' : 's'
        const moves = !p.total
          ? ''
          : isConnected(p)
            ? ` Its ${p.total} to-do${plural} stay${plural ? '' : 's'} in ${esc(p.folder)} and come back if you connect it again.`
            : ` Its ${p.total} to-do${plural} move${plural ? '' : 's'} to No project.`
        return `<div class="proj-row is-confirm">${mark}<span class="confirm-text">Delete ${esc(p.name)}?${moves}</span><span class="confirm-actions"><button class="text-btn" type="button" data-action="project-delete-cancel">Cancel</button><button class="text-btn danger" type="button" data-action="project-delete" data-tag="${esc(p.name)}">Delete</button></span></div>`
      }
      const name =
        v.renaming === key
          ? `<input id="p-rename" class="proj-input" value="${esc(p.name)}" data-tag="${esc(p.name)}" maxlength="60" autocomplete="off" spellcheck="false" aria-label="Rename ${esc(p.name)}" />`
          : `<span class="proj-name">${esc(p.name)}</span>`
      const repo = isConnected(p)
        ? `<span class="proj-repo" title="${esc(`${repoLabel(p.repo)}/${p.folder}`)}">${esc(p.folder)}</span>`
        : p.repo
          ? `<span class="proj-repo" title="${esc(p.repo)}">${esc(repoLabel(p.repo))}</span>`
          : '<span class="proj-repo is-none">—</span>'
      const menuName = projectMenu(p.name)
      const m = v.menu?.name === menuName ? v.menu : null
      const more = menuHtml(menuName, DOTS_ICON, m?.items ?? [], m?.current ?? '', m !== null, m?.active ?? -1, 'proj-more', `${p.name}: rename, prefix, colour, repository, folder, delete`, m?.empty ?? '')
      const palette = v.palette === key ? paletteHtml(p.name, p.color, 'project-color') : ''
      const status = projectStatusHtml(p, v.problems === key ? (v.convert ?? null) : null, v.importing?.name === key ? v.importing.view : null)
      const info = v.prefixes?.[key]
      const tag = v.prefixes && info?.prefix && v.prefixing !== key ? `<span class="proj-prefix-tag" title="Prefix">${esc(info.prefix)}</span>` : ''
      const editor = v.prefixing === key ? prefixEditorHtml(p, info, v.prefixErrors?.[key]) : ''
      return `<div class="proj-row${v.palette === key ? ' is-picking' : ''}">${mark}${name}${tag}${repo}<span class="proj-n" title="${p.open} open">${p.open}</span>${more}</div>${status}${palette}${editor}`
    })
    .join('')
}

/** `adding`: the colour the new project will get, or null for the + New project row. */
export const newProjectHtml = (adding: TagColor | null): string =>
  adding
    ? `<div class="proj-row is-new"><span class="project" data-color="${esc(adding)}"><span class="dot"></span></span><input id="p-new" class="proj-input" placeholder="Project name" maxlength="60" autocomplete="off" spellcheck="false" aria-label="New project name" /></div>`
    : `<button class="proj-add" type="button" data-action="project-new">${PLUS_ICON}New project</button>`

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** Local time as `3 Dec 2026, 00:12`. */
export function exactTime(at: number): string {
  const d = new Date(at)
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${time}`
}

const dateProp = (name: string, at: number, now: number): string =>
  `<div class="prop"><span class="prop-name">${name}</span><span class="prop-value muted"><time datetime="${new Date(at).toISOString()}" title="${exactTime(at)}">${ago(at, now)}</time></span></div>`

/** Updated shows only when it is a minute or more from both created and completed. */
export function detailsDatesHtml(todo: Todo, now: number): string {
  const apart = (at: number | null): boolean => at === null || Math.abs(todo.updatedAt - at) >= 60_000
  return [
    dateProp('Created', todo.createdAt, now),
    apart(todo.createdAt) && apart(todo.doneAt) ? dateProp('Updated', todo.updatedAt, now) : '',
    todo.doneAt === null ? '' : dateProp('Completed', todo.doneAt, now)
  ].join('')
}

/** `name`: its project, else its own name; `title`: its own name; `host`: the computer it is on, when the list spans two. */
export type WorkspaceOption = { id: string; name: string; branch: string | null; title?: string | null; host?: string | null }
export type PastSession = { sessionId: string; agent: string; title: string; updatedAt: number; running: boolean }
/** An agent with a terminal, from `agents.running`. */
export type RunningAgent = { terminalId: string; agent: string | null; title: string | null; state: AgentState; workspace: string; branch: string | null }
/** What the last send said; `leaving` while it fades out. */
export type SendNote = { text: string; error: boolean; leaving: boolean }

/** What the Agent section shows besides the to-do; null lists are still loading. */
export type AgentPanel = {
  recent: readonly PastSession[] | null
  menu: { name: string; active: number } | null
  running: readonly RunningAgent[] | null
  sending: boolean
  note: SendNote | null
  copied: Copied
}

export const workspaceItems = (workspaces: readonly WorkspaceOption[]): MenuItem[] =>
  workspaces.map((w) => {
    // Several workspaces share a project: each shows its own name beside it, else its branch.
    const own = w.title && w.title !== w.name ? w.title : w.branch && w.branch !== w.name ? w.branch : null
    return { value: w.id, label: w.name, ...(w.host ? { group: w.host } : {}), ...(own ? { hint: own, title: `${w.name} · ${own}` } : {}) }
  })

/** Where Start points at first: the to-do's project on its main checkout, else the focused workspace, else the first. */
export function startWorkspaceFor(todo: { project: string | null } | null, workspaces: readonly WorkspaceOption[], focused: string | null): string | null {
  const project = todo?.project?.toLowerCase()
  const mine = project ? workspaces.filter((w) => w.name.toLowerCase() === project) : []
  if (mine.length) return (mine.find((w) => w.id === focused) ?? mine.find((w) => w.branch === 'main' || w.branch === 'master') ?? mine[0]).id
  return workspaces.find((w) => w.id === focused)?.id ?? workspaces[0]?.id ?? null
}

/** Past sessions not linked yet. */
export const recentItems = (todo: Todo, recent: readonly PastSession[], now: number): MenuItem[] =>
  recent
    .filter((r) => !todo.sessions.some((s) => s.sessionId === r.sessionId))
    .map((r) => ({
      value: r.sessionId,
      label: r.title.trim() || 'Untitled session',
      hint: `${agentName(r.agent)} · ${r.running ? 'running' : ago(r.updatedAt, now)}`
    }))

/** Each running agent by name, where it runs and its live state. */
export const runningItems = (running: readonly RunningAgent[]): MenuItem[] =>
  running.map((a) => ({
    value: a.terminalId,
    label: agentName(a.agent),
    hint: whereOf(a),
    mark: `<span class="agent-dot is-${esc(a.state)}"></span>`
  }))

const LINK_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2-2a2.6 2.6 0 0 0-3.7-3.7l-.8.8M9.2 6.8a2.6 2.6 0 0 0-3.7 0l-2 2a2.6 2.6 0 0 0 3.7 3.7l.8-.8"/></svg>'
const SEND_ICON = icon16('<path d="M2.5 8h8.5M7.5 4.5 11 8l-3.5 3.5M13.5 3.5v9"/>')

/** A quiet line with a send's outcome. */
const noteHtml = (note: SendNote | null): string =>
  note ? `<p class="send-note${note.error ? ' is-error' : ''}${note.leaving ? ' is-leaving' : ''}" role="status">${esc(note.text)}</p>` : ''

/** Linked sessions; then Link a past session, Send to session and Copy for agent. */
export function detailsAgentHtml(todo: Todo, p: AgentPanel, now: number): string {
  const id = esc(todo.id)
  const sessions = todo.sessions.length
    ? `<ul class="sessions">${todo.sessions
        .map((s) => {
          const key = esc(sessionKey(s))
          const agent = esc(agentName(s.agent))
          const state = esc(STATE_NAME[stateOf(s)])
          const sub = `${esc(whereOf(s))} · ${ago(s.at, now)}`
          return `<li class="session">${agentDot(s)}<span class="session-text" title="${agent} · ${state} · ${sub}"><span class="session-head"><span class="session-agent">${agent}</span><span class="session-state">${state}</span></span><span class="session-sub">${sub}</span></span><button class="text-btn session-open" type="button" data-action="session-open" data-id="${id}" data-key="${key}">Open</button><button class="label-x" type="button" data-action="session-unlink" data-id="${id}" data-key="${key}" aria-label="Unlink the ${agent} session" title="Unlink">${X_ICON}</button></li>`
        })
        .join('')}</ul>`
    : '<p class="agent-empty">No sessions yet.</p>'
  const open = (name: string): boolean => p.menu?.name === name
  const active = (name: string): number => (p.menu?.name === name ? p.menu.active : -1)
  const link = menuHtml(
    'link-session',
    `${LINK_ICON}Link a past session`,
    recentItems(todo, p.recent ?? [], now),
    '',
    open('link-session'),
    active('link-session'),
    'link-pick',
    'Link a past session',
    p.recent === null ? 'Loading…' : 'No past sessions here'
  )
  const send = menuHtml(
    'send-session',
    `${SEND_ICON}${p.sending ? 'Sending…' : 'Send to session'}`,
    runningItems(p.running ?? []),
    '',
    open('send-session'),
    active('send-session'),
    'send-pick',
    'Send to a running agent',
    p.running === null ? 'Loading…' : 'No agents running'
  )
  const copy = copyButton('copy-handoff', 'text-btn copy-handoff', 'Copy the to-do for an agent', `${COPY}Copy for agent`, p.copied)
  return `${sessions}<div class="agent-handoff">${link}${send}${copy}</div>${noteHtml(p.note)}`
}
