// Pure HTML builders for the Notes pane; notes.ts wires the events (`data-note-action`).
import type { Note } from '../notes'
import { esc, renderMarkdown } from './markdown'
import { ago, COPY } from './view'

const icon = (paths: string): string => `<svg viewBox="0 0 16 16" aria-hidden="true">${paths}</svg>`
const PLUS = icon('<path d="M8 3v10M3 8h10"/>')
const OPEN = icon('<path d="M9 2.5H4.5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1V6L9 2.5Z"/><path d="M9 2.5V6h3.5"/>')
const CHEVRON = icon('<path d="m5 6.5 3 3 3-3"/>')
const BACK = icon('<path d="M10 3.5 5.5 8l4.5 4.5"/>')
const TRASH = icon('<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/>')

const iconButton = (action: string, label: string, svg: string): string =>
  `<button class="notes-btn" type="button" data-note-action="${action}" title="${label}" aria-label="${label}">${svg}</button>`

export const notesToggleTitle = (collapsed: boolean): string => (collapsed ? 'Show notes' : 'Hide notes')

/** Built once: notes.ts then updates the toggle and count in place, so the chevron turns instead of being replaced. */
export function notesHeadHtml(count: number, collapsed: boolean): string {
  return `<button class="notes-toggle" type="button" data-note-action="collapse" aria-expanded="${!collapsed}" title="${notesToggleTitle(collapsed)}">${CHEVRON}<span class="notes-title">Notes</span><span class="notes-count"${count ? '' : ' hidden'}>${count}</span></button><span class="notes-actions">${iconButton('open-file', 'Open a .md file', OPEN)}${iconButton('new', 'New note', PLUS)}</span>`
}

/** "Created Dec 1 · Edited 2h ago" (Edited only once it was), with the exact times on hover. */
export function noteMetaHtml(note: Note, now: number): string {
  const exact = (at: number): string => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  const sameYear = new Date(note.createdAt).getFullYear() === new Date(now).getFullYear()
  const created = new Date(note.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(!sameYear && { year: 'numeric' }) })
  const edited = note.updatedAt !== note.createdAt
  const text = `Created ${created}${edited ? ` · Edited ${ago(note.updatedAt, now)}` : ''}`
  const title = `Created ${exact(note.createdAt)}${edited ? `\nEdited ${exact(note.updatedAt)}` : ''}`
  return `<span class="note-meta" title="${esc(title)}">${esc(text)}</span>`
}

/** The notes as bars, newest first; `last` (the note just left) stays highlighted. */
export function notesListHtml(notes: readonly Note[], last: string | null, now: number): string {
  if (!notes.length)
    return `<p class="notes-empty">Paste markdown, drop a .md file, or <button type="button" data-note-action="new">start a note</button>.</p>`
  const bar = (n: Note): string =>
    `<button class="note-row${n.id === last ? ' is-on' : ''}" type="button" data-note-action="open" data-id="${esc(n.id)}"${n.source ? ` title="${esc(n.source)}"` : ''}><span class="note-row-title">${esc(n.title)}</span>${noteMetaHtml(n, now)}</button>`
  return `<div class="notes-list notes-page">${notes.map(bar).join('')}</div>`
}

/** An open note: back, Copy and Delete on top, its dates and source, then the markdown (a click edits). */
export function noteViewHtml(note: Note, now: number): string {
  const nav = `<div class="note-nav"><button class="back" type="button" data-note-action="back" title="Back to the notes (Esc)">${BACK}Notes</button><span class="note-tools"><button class="back note-action" type="button" data-note-action="copy" title="Copy the markdown">${COPY}<span>Copy</span></button><button class="back note-action is-danger" type="button" data-note-action="delete" title="Delete the note">${TRASH}<span>Delete</span></button></span></div>`
  const source = note.source ? ` · <span class="note-source">${esc(note.source)}</span>` : ''
  const body = note.body.trim()
    ? `<div class="md note-md" data-note-action="edit" title="Click to edit">${renderMarkdown(note.body, 'note')}</div>`
    : `<button class="md-empty note-md" type="button" data-note-action="edit">Write in markdown…</button>`
  return `<article class="note-view notes-page" data-id="${esc(note.id)}">${nav}<p class="note-dates">${noteMetaHtml(note, now)}${source}</p>${body}</article>`
}

export const undoHtml = (): string =>
  `<span class="notes-undo-text">Note deleted</span><button type="button" data-note-action="undo">Undo</button>`
