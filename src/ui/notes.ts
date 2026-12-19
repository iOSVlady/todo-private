// The Notes pane under the panel's to-dos: reads storage, writes through the worker's notes.* requests.
import { toggleChecklistItem } from '../model'
import { clampSplit, isMarkdownFile, NOTES_KEY, NOTES_SETTING, NOTES_UI_KEY, parseNotesUi, readNotes, type Note, type NotesUi } from '../notes'
import { coalesceReload } from '../store'
import { back, canBack, canForward, currentId, forward, LIST, previous, prune, push, startHistory, type History } from './history'
import { copyText } from './clipboard'
import { esc } from './html'
import { continueList, lineEndOffset } from './markdown'
import { notesHeadHtml, notesListHtml, notesToggleTitle, noteViewHtml, undoHtml } from './notes-view'
import { COPIED } from './view'
import type { Direction } from './swipe'

const UNDO_MS = 5000
const SAVE_MS = 400
const EASE_OUT = 'cubic-bezier(0.2, 0.8, 0.2, 1)'
/** Opening and closing the pane: its height moves for FOLD_MS, the body and divider fade for FADE_MS. */
const FOLD_MS = 220
const FADE_MS = 150
/** Closing, the body is mostly faded before the pane starts to fold; opening, it fades in as the pane nears its height. */
const FOLD_LAG = 90
const FADE_LAG = 130

/** The pane's own back and forward (the bars ↔ an open note), driven by app.ts's swipes, keys and mouse buttons. */
export type NotesNav = {
  pane: HTMLElement
  canGo: (direction: Direction) => boolean
  go: (direction: Direction) => void
  /** Esc: from an open note back to the bars; false when none is open. */
  close: () => boolean
}

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id)
  if (!found) throw new Error(`page markup is missing #${id}`)
  return found as T
}

export function startNotes(): NotesNav {
  const pane = element('notes')
  const head = element('notes-head')
  const body = element('notes-body')
  const bar = element('notes-undo')
  const divider = element('notes-divider')
  const fileInput = element<HTMLInputElement>('notes-file')
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')

  let notes: Note[] = []
  let ui: NotesUi = parseNotesUi(null)
  let enabled = true
  let history: History = startHistory()
  /** The note last left, highlighted among the bars. */
  let last: string | null = null
  let editing: { id: string; area: HTMLTextAreaElement; timer?: ReturnType<typeof setTimeout> } | null = null
  let removing: { note: Note; history: History; timer: ReturnType<typeof setTimeout> } | null = null
  let leaving = false
  let barTimer: ReturnType<typeof setTimeout> | undefined
  /** The open/close animation running, if any. */
  let folding: Animation[] = []

  // The header is built once and updated in place, so its chevron turns rather than flickers.
  head.innerHTML = notesHeadHtml(0, ui.collapsed)
  const toggle = head.querySelector('.notes-toggle') as HTMLElement
  const count = head.querySelector('.notes-count') as HTMLElement

  const shown = (): Note[] => notes.filter((n) => n.id !== removing?.note.id)
  const exists = (id: string): boolean => shown().some((n) => n.id === id)
  const current = (): Note | null => shown().find((n) => n.id === currentId(history)) ?? null

  function saveUi(patch: Partial<NotesUi>): void {
    ui = { ...ui, ...patch }
    void orca.storage.set(NOTES_UI_KEY, ui)
  }

  function say(html: string, ms: number): void {
    clearTimeout(barTimer)
    bar.innerHTML = html
    bar.hidden = false
    barTimer = setTimeout(() => (bar.hidden = true), ms)
  }

  const run = <T>(call: Promise<T>): Promise<T | null> =>
    call.catch((error: unknown) => {
      say(`<span class="notes-undo-text">${esc(error instanceof Error ? error.message : 'The note could not be saved.')}</span>`, 6000)
      void load()
      return null
    })

  function paintHead(): void {
    const n = shown().length
    toggle.setAttribute('aria-expanded', String(!ui.collapsed))
    toggle.title = notesToggleTitle(ui.collapsed)
    count.textContent = String(n)
    count.hidden = !n
  }

  /** The pane open or closed at rest: what render shows, and where a fold lands. */
  function showFold(): void {
    divider.hidden = !enabled || ui.collapsed
    pane.classList.toggle('is-collapsed', ui.collapsed)
    body.hidden = ui.collapsed
    body.inert = ui.collapsed
  }

  /** Ends a running fold at its destination. */
  function settleFold(): void {
    if (!folding.length) return
    const running = folding
    folding = []
    for (const animation of running) animation.cancel()
    showFold()
  }

  /**
   * Opens or closes the pane: its height moves between the header and the stored split (the to-dos follow in the same
   * frame), the body and divider fade out before it folds and in as it opens, and the chevron turns (CSS). A fold
   * interrupted by another turns around from where it is.
   */
  function fold(collapsed: boolean): void {
    const from = pane.getBoundingClientRect().height
    const opacity = (el: HTMLElement): number => (el.hidden ? 0 : Number(getComputedStyle(el).opacity))
    const bodyFrom = opacity(body)
    const dividerFrom = opacity(divider)
    settleFold()
    saveUi({ collapsed })
    showFold()
    paintHead()
    if (!enabled) return
    if (reducedMotion.matches) {
      if (!collapsed) body.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS, easing: 'ease-out' })
      return
    }
    const to = pane.getBoundingClientRect().height
    // Closing, the body (already inert) and the divider stay laid out while they fade; showFold hides them once it lands.
    body.hidden = false
    divider.hidden = false
    // A plain ease-out: the slide's sharper curve would cover most of the height in the first frames.
    const timing = (duration: number, delay: number): KeyframeAnimationOptions => ({ duration, delay, easing: 'ease-out', fill: 'both' })
    const height = [{ height: `${from}px` }, { height: `${to}px` }]
    const running = collapsed
      ? [
          body.animate([{ opacity: bodyFrom }, { opacity: 0 }], timing(FADE_MS, 0)),
          divider.animate([{ opacity: dividerFrom }, { opacity: 0 }], timing(FADE_MS, 0)),
          pane.animate(height, timing(FOLD_MS, FOLD_LAG))
        ]
      : [
          pane.animate(height, timing(FOLD_MS, 0)),
          body.animate([{ opacity: bodyFrom }, { opacity: 1 }], timing(FADE_MS, FADE_LAG)),
          divider.animate([{ opacity: dividerFrom }, { opacity: 1 }], timing(FADE_MS, FADE_LAG))
        ]
    folding = running
    void Promise.all(running.map((a) => a.finished)).then(
      () => {
        if (folding === running) settleFold()
      },
      () => undefined
    )
  }

  function render(): void {
    document.body.classList.toggle('has-notes', enabled)
    document.body.style.setProperty('--notes-split', String(ui.split))
    pane.hidden = !enabled
    if (!enabled) settleFold()
    if (!folding.length) showFold()
    paintHead()
    if (editing) return
    const note = current()
    body.innerHTML = note ? noteViewHtml(note, Date.now()) : notesListHtml(shown(), last, Date.now())
  }

  /** Shows the current page of `next` (deleted notes dropped); `direction` slides the new page in from its side, as the to-dos do. */
  function navigate(next: History, direction?: Direction): void {
    const from = currentId(history)
    if (editing) closeEditor()
    history = prune(next, exists)
    const id = currentId(history)
    if (from && from !== id) last = from
    if (ui.selected !== id) saveUi({ selected: id })
    render()
    if (!direction || id === from) return
    body.scrollTop = 0
    const shift = reducedMotion.matches ? 'none' : `translateX(${direction === 'back' ? -28 : 28}px)`
    body
      .querySelector('.notes-page')
      ?.animate([{ opacity: 0, transform: shift }, { opacity: 1, transform: 'none' }], { duration: reducedMotion.matches ? 150 : 280, easing: EASE_OUT })
  }

  const openNote = (id: string): void => navigate(push(history, { kind: 'details', id }), 'forward')
  /** A back when the bars are the page before. */
  const closeNote = (): void => navigate(previous(history)?.kind === 'list' ? back(history) : push(history, LIST), 'back')

  async function load(): Promise<void> {
    notes = await readNotes(orca.storage)
    history = prune(history, exists)
    render()
  }

  /** One load at a time; a save's index change and the next one queue just one more, and none rejects uncaught. */
  const reloadNotes = coalesceReload(load)

  async function add(text: string, source: string | null, edit = false): Promise<void> {
    const note = (await run(orca.plugin.request('notes.add', { body: text, source }))) as Note | null
    if (!note) return
    notes = [note, ...notes.filter((n) => n.id !== note.id)]
    if (ui.collapsed) fold(false)
    openNote(note.id)
    if (edit) openEditor(note, null)
  }

  function save(): void {
    if (!editing) return
    clearTimeout(editing.timer)
    const { id, area } = editing
    const note = notes.find((n) => n.id === id)
    if (!note || note.body === area.value) return
    notes = notes.map((n) => (n.id === id ? { ...n, body: area.value, updatedAt: Date.now() } : n))
    void run(orca.plugin.request('notes.update', { id, body: area.value }))
  }

  function openEditor(note: Note, line: number | null): void {
    closeEditor()
    const view = body.querySelector('.note-md')
    if (!view) return
    const area = document.createElement('textarea')
    area.className = 'md-editor note-editor'
    area.value = note.body
    area.placeholder = 'Write in markdown…'
    area.setAttribute('aria-label', 'Note')
    view.replaceWith(area)
    editing = { id: note.id, area }
    fit(area)
    area.focus({ preventScroll: true })
    const at = line === null ? area.value.length : lineEndOffset(area.value, line)
    area.setSelectionRange(at, at)
  }

  function fit(area: HTMLTextAreaElement): void {
    area.style.height = 'auto'
    area.style.height = `${area.scrollHeight}px`
  }

  /** Saves and shows the note again; a note left empty is removed, and the bars come back. */
  function closeEditor(): void {
    if (!editing) return
    save()
    const { id, area } = editing
    editing = null
    if (!area.value.trim() && notes.some((n) => n.id === id)) {
      notes = notes.filter((n) => n.id !== id)
      history = prune(history, exists)
      if (last === id) last = null
      void run(orca.plugin.request('notes.remove', { id }))
    }
    render()
  }

  function commitRemoval(): void {
    if (!removing) return
    const { note, timer } = removing
    clearTimeout(timer)
    removing = null
    notes = notes.filter((n) => n.id !== note.id)
    void run(orca.plugin.request('notes.remove', { id: note.id }))
  }

  /** The note folds away, the bars come back, and a toast offers Undo; the note is only removed once that passes. */
  async function remove(note: Note): Promise<void> {
    if (leaving) return
    leaving = true
    const reduce = reducedMotion.matches
    const frames = reduce
      ? [{ opacity: 1 }, { opacity: 0 }]
      : [
          { opacity: 1, transform: 'none', clipPath: 'inset(0 0 0 0)' },
          { opacity: 0, transform: 'translateY(-6px) scale(0.985)', clipPath: 'inset(0 0 55% 0)' }
        ]
    await body
      .querySelector('.note-view')
      ?.animate(frames, { duration: reduce ? 150 : 260, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' })
      .finished.catch(() => undefined)
    leaving = false
    commitRemoval()
    const timer = setTimeout(() => {
      commitRemoval()
      render()
    }, UNDO_MS)
    removing = { note, history, timer }
    const pruned = prune(history, exists)
    navigate(currentId(pruned) ? push(pruned, LIST) : pruned, 'back')
    say(undoHtml(), UNDO_MS)
  }

  /** Puts the note back as it was, open again with the same history. */
  function undo(): void {
    if (!removing) return
    clearTimeout(removing.timer)
    const restored = removing.history
    removing = null
    bar.hidden = true
    navigate(restored, 'forward')
  }

  function readFiles(files: Iterable<File>): void {
    const all = [...files]
    const markdown = all.filter((f) => isMarkdownFile(f.name, f.type))
    if (markdown.length < all.length) say('<span class="notes-undo-text">Only .md files open as notes.</span>', 3000)
    for (const file of markdown) {
      const reader = new FileReader()
      reader.onload = () => void add(String(reader.result ?? ''), file.name)
      reader.onerror = () => say(`<span class="notes-undo-text">Could not read ${esc(file.name)}.</span>`, 4000)
      reader.readAsText(file)
    }
  }

  /** "Copied ✓" for a moment; the code blocks' icon button just shows the check. */
  function flashCopied(button: HTMLElement, ok: boolean): void {
    const before = button.innerHTML
    const label = button.querySelector('span') ? `<span>${ok ? 'Copied' : 'Copy failed'}</span>` : ''
    button.classList.add(ok ? 'is-copied' : 'is-failed')
    button.innerHTML = `${ok ? COPIED : button.querySelector('svg')?.outerHTML ?? ''}${label}`
    setTimeout(() => {
      button.classList.remove('is-copied', 'is-failed')
      button.innerHTML = before
    }, 1500)
  }

  pane.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null
    if (!target) return
    const action = target.closest<HTMLElement>('[data-note-action]')
    const name = action?.dataset.noteAction
    // Copying keeps the editor open; any other action saves and closes it first.
    if (editing && action && name !== 'copy' && name !== 'copy-code') closeEditor()
    const note = current()
    const check = target.closest<HTMLElement>('[data-action="check-item"][data-field="note"]')
    if (check && note) {
      const body = toggleChecklistItem(note.body, Number(check.dataset.index))
      notes = notes.map((n) => (n.id === note.id ? { ...n, body, updatedAt: Date.now() } : n))
      render()
      void run(orca.plugin.request('notes.update', { id: note.id, body }))
      return
    }
    switch (name) {
      case 'collapse':
        fold(!ui.collapsed)
        break
      case 'new':
        void add('', null, true)
        break
      case 'open-file':
        fileInput.click()
        break
      case 'open':
        if (action?.dataset.id) openNote(action.dataset.id)
        break
      case 'back':
        closeNote()
        break
      case 'copy':
        if (note && action) {
          void copyText(editing?.area.value ?? note.body).then((ok) => flashCopied(action, ok))
          editing?.area.focus({ preventScroll: true })
        }
        break
      case 'copy-code': {
        const code = action?.closest('.md-code')?.querySelector('pre')?.textContent ?? ''
        if (action) void copyText(code).then((ok) => flashCopied(action, ok))
        break
      }
      case 'delete':
        if (note) void remove(note)
        break
      case 'undo':
        undo()
        break
      case 'edit': {
        // Links, and selecting text, are not a click to edit.
        if (!note || target.closest('a, button:not(.md-empty)') || window.getSelection()?.toString()) break
        const line = Number(target.closest<HTMLElement>('[data-line]')?.dataset.line)
        openEditor(note, Number.isInteger(line) ? line : null)
        break
      }
    }
  })

  body.addEventListener('input', (event) => {
    if (!editing || event.target !== editing.area) return
    fit(editing.area)
    clearTimeout(editing.timer)
    editing.timer = setTimeout(save, SAVE_MS)
  })
  body.addEventListener('keydown', (event) => {
    const area = editing?.area
    if (!area || event.target !== area) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeEditor()
    } else if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      const before = area.value.slice(0, area.selectionStart)
      const line = before.slice(before.lastIndexOf('\n') + 1)
      const next = continueList(line)
      if (next === null) return
      event.preventDefault()
      if (next === '') area.setRangeText('', area.selectionStart - line.length, area.selectionStart, 'end')
      else area.setRangeText(`\n${next}`, area.selectionStart, area.selectionEnd, 'end')
      area.dispatchEvent(new Event('input', { bubbles: true }))
    }
  })
  // Clicking away closes the editor; leaving the app keeps it open. A pane action closes it on click instead, so its button survives.
  body.addEventListener('focusout', (event) => {
    if (!editing || event.target !== editing.area) return
    if (event.relatedTarget instanceof Element && pane.contains(event.relatedTarget) && event.relatedTarget.closest('[data-note-action]')) return
    if (document.hasFocus()) closeEditor()
    else save()
  })

  // Pasting markdown into the pane (not into the editor) makes a note of it.
  pane.addEventListener('paste', (event) => {
    if (editing || event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return
    const text = event.clipboardData?.getData('text/plain') ?? ''
    if (!text.trim()) return
    event.preventDefault()
    void add(text, null)
  })

  fileInput.addEventListener('change', () => {
    if (fileInput.files) readFiles(fileInput.files)
    fileInput.value = ''
  })

  const carriesFiles = (event: DragEvent): boolean => event.dataTransfer?.types.includes('Files') ?? false
  pane.addEventListener('dragover', (event) => {
    if (!carriesFiles(event)) return
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    pane.classList.add('is-drop')
  })
  pane.addEventListener('dragleave', (event) => {
    if (!(event.relatedTarget instanceof Node && pane.contains(event.relatedTarget))) pane.classList.remove('is-drop')
  })
  pane.addEventListener('drop', (event) => {
    if (!carriesFiles(event)) return
    event.preventDefault()
    pane.classList.remove('is-drop')
    if (event.dataTransfer) readFiles(event.dataTransfer.files)
  })
  // A file dropped elsewhere in the panel must not replace the page.
  for (const type of ['dragover', 'drop'] as const) {
    document.addEventListener(type, (event) => {
      if (carriesFiles(event) && !(event.target instanceof Node && pane.contains(event.target))) event.preventDefault()
    })
  }

  // The divider: drag, arrow keys, or a double click to reset to half.
  const setSplit = (split: number, persist: boolean): void => {
    settleFold()
    const next = clampSplit(split)
    if (persist) saveUi({ split: next })
    else ui = { ...ui, split: next }
    document.body.style.setProperty('--notes-split', String(next))
  }
  divider.addEventListener('pointerdown', (event) => {
    event.preventDefault()
    divider.setPointerCapture(event.pointerId)
    divider.classList.add('is-dragging')
  })
  divider.addEventListener('pointermove', (event) => {
    if (divider.hasPointerCapture(event.pointerId)) setSplit((innerHeight - event.clientY) / innerHeight, false)
  })
  divider.addEventListener('pointerup', (event) => {
    if (!divider.hasPointerCapture(event.pointerId)) return
    divider.releasePointerCapture(event.pointerId)
    divider.classList.remove('is-dragging')
    setSplit(ui.split, true)
  })
  divider.addEventListener('dblclick', () => setSplit(0.5, true))
  divider.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    event.preventDefault()
    setSplit(ui.split + (event.key === 'ArrowUp' ? 0.05 : -0.05), true)
  })

  addEventListener('pagehide', commitRemoval)

  const readSetting = (): Promise<void> =>
    orca.settings.get(NOTES_SETTING).then(
      (value) => {
        enabled = value !== false
        if (!enabled) closeEditor()
        render()
      },
      () => undefined
    )

  orca.storage.onDidChange(({ key }) => {
    if (key === NOTES_KEY) reloadNotes()
  })
  orca.settings.onDidChange(({ key }) => {
    if (key === NOTES_SETTING) void readSetting()
  })

  void (async () => {
    ui = parseNotesUi(await orca.storage.get(NOTES_UI_KEY))
    // The note open last time opens again, with the bars one step back.
    if (ui.selected) history = push(history, { kind: 'details', id: ui.selected })
    await readSetting()
    await load()
  })().catch(() => say('<span class="notes-undo-text">Could not load the notes.</span>', 6000))

  return {
    pane,
    canGo: (direction) => enabled && !ui.collapsed && (direction === 'back' ? canBack(history) : canForward(history)),
    go: (direction) => navigate(direction === 'back' ? back(history) : forward(history), direction),
    close: () => {
      if (!enabled || ui.collapsed || !current()) return false
      closeNote()
      return true
    }
  }
}
