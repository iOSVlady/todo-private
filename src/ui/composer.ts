// The New to-do page: a full-screen form with the title and description apart, and the fields beside them.
import type { Bot } from '../bots'
import { STATUS_NAME, tagColor, type Priority, type Status } from '../model'
import { esc } from './html'
import { avatarHtml, PRIORITY_COLOR, PRIORITY_NAME, STATUS_COLOR } from './view'

export type Draft = {
  title: string
  description: string
  status: Status
  priority: Priority | null
  assignee: string
  project: string
  tags: string
  /** Pasted or dropped pictures; `id` is set once the upload is done. */
  pictures: Picture[]
}

export type Picture = { src: string; id: string | null }

export type ComposerSetup = {
  bots: readonly Bot[]
  projects: readonly string[]
  /** Project colours, as the board shows them. */
  colors: Readonly<Record<string, string>>
  /** What a fresh draft starts with. */
  project: string | null
  status: Status
  /** Saves the to-do; a rejection keeps the page open with its message. */
  create(draft: Draft): Promise<unknown>
  /** Makes a picture small enough to send; rejects when it cannot be read. */
  shrink(file: File): Promise<string>
  /** Stores a shrunk picture and names it. */
  upload(src: string): Promise<string | null>
  /** Shows pictures over the whole screen, from the one at `start`. */
  view(srcs: string[], start: number): void
}

export const MAX_PICTURES = 6

export const emptyDraft = (setup: Pick<ComposerSetup, 'project' | 'status'>): Draft => ({
  title: '',
  description: '',
  status: setup.status,
  priority: null,
  assignee: '',
  project: setup.project ?? '',
  tags: '',
  pictures: []
})

/** Words of the Labels field, without `#`, each once. */
export const tagsOf = (text: string): string[] => [...new Set(text.split(/[\s,]+/).map((t) => t.replace(/^#/, '').trim().toLowerCase()).filter(Boolean))]

const option = (value: string, label: string, chosen: string): string =>
  `<option value="${esc(value)}"${value === chosen ? ' selected' : ''}>${esc(label)}</option>`

const chip = (pick: string, value: string, color: string, on: boolean, inner: string): string =>
  `<button class="chip${on ? '' : ' is-off'}" type="button" role="radio" aria-checked="${on}" data-color="${esc(color)}" data-nt-pick="${pick}" data-value="${esc(value)}">${inner}</button>`

/** The same rows as on a card: Status, Priority, Assignee, Project, Labels. */
export function propsHtml(draft: Draft, setup: Pick<ComposerSetup, 'bots' | 'projects' | 'colors'>): string {
  const statuses: Status[] = ['backlog', 'ready', 'doing', 'pending', 'review']
  const priorities = ['high', 'med', 'low', 'none'] as const
  const names = [...new Set([...setup.projects, ...(draft.project ? [draft.project] : [])])]
  const person = (value: string, mark: string, name: string): string =>
    `<button class="nt-person${draft.assignee === value ? ' is-on' : ''}" type="button" role="radio" aria-checked="${draft.assignee === value}" data-nt-pick="assignee" data-value="${esc(value)}">${mark}${esc(name)}</button>`
  const row = (name: string, value: string, top = false): string =>
    `<div class="prop${top ? ' prop-top' : ''}"><span class="prop-name">${name}</span><span class="prop-value chips">${value}</span></div>`
  return [
    row('Status', statuses.map((st) => chip('status', st, STATUS_COLOR[st], draft.status === st, esc(STATUS_NAME[st]))).join('')),
    row('Priority', priorities.map((p) => chip('priority', p, p === 'none' ? 'gray' : PRIORITY_COLOR[p], (draft.priority ?? 'none') === p, p === 'none' ? 'None' : esc(PRIORITY_NAME[p]))).join('')),
    row(
      'Assignee',
      [
        person('', '<span class="avatar is-none" aria-hidden="true"></span>', 'Nobody'),
        person('me', avatarHtml('me', setup.bots, false), 'You'),
        ...setup.bots.map((b) => person(b.name, avatarHtml(`bot:${b.id}`, setup.bots, false), b.name))
      ].join(''),
      true
    ),
    row(
      'Project',
      [
        chip('project', '', 'gray', !draft.project, 'No project'),
        ...names.map((n) => chip('project', n, tagColor(n.toLowerCase(), setup.colors as never), draft.project === n, `<span class="nt-dot"></span>${esc(n)}`))
      ].join(''),
      true
    ),
    `<div class="prop"><span class="prop-name">Labels</span><span class="prop-value"><input class="tag-add nt-tags" data-nt="tags" autocomplete="off" placeholder="Add labels: ui, ціни" value="${esc(draft.tags)}" /></span></div>`
  ].join('')
}

export function composerHtml(draft: Draft, setup: Pick<ComposerSetup, 'bots' | 'projects' | 'colors'>, more: boolean, problem: string | null, busy: boolean): string {
  return `<div class="nt-page" role="dialog" aria-modal="true" aria-label="New to-do">
  <header class="nt-head"><h2>New to-do</h2><button class="icon-btn nt-close" type="button" data-nt-act="close" aria-label="Close" title="Close (Esc)"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8"/></svg></button></header>
  <div class="nt-body">
    <input class="nt-title" data-nt="title" maxlength="300" autocomplete="off" placeholder="Title" aria-label="Title" value="${esc(draft.title)}" />
    <textarea class="nt-desc" data-nt="description" placeholder="Description: what, why, how to check. Markdown; - [ ] makes a checklist. Paste or drop pictures here." aria-label="Description">${esc(draft.description)}</textarea>
    <div class="nt-pics">${picturesHtml(draft.pictures)}</div>
    <div class="props nt-fields">${propsHtml(draft, setup)}</div>
  </div>
  <footer class="nt-foot">
    ${problem ? `<p class="nt-problem" role="alert">${esc(problem)}</p>` : ''}
    <label class="nt-more"><input type="checkbox" data-nt="more"${more ? ' checked' : ''} /> Create another</label>
    <button class="nt-btn" type="button" data-nt-act="close">Cancel</button>
    <button class="nt-btn nt-primary" type="button" data-nt-act="create"${busy || !ready(draft) ? ' disabled' : ''}>${busy ? 'Creating…' : 'Create'}<kbd>${/Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'}↵</kbd></button>
  </footer>
</div>`
}

const ready = (draft: Draft): boolean => Boolean(draft.title.trim()) && draft.pictures.every((p) => p.id)

export function picturesHtml(pictures: readonly Picture[]): string {
  const items = pictures
    .map((p, i) => `<span class="attached-item${p.id ? '' : ' is-loading'}"><button class="nt-view" type="button" data-nt-act="view" data-index="${i}" title="Open large"><img src="${esc(p.src)}" alt="Picture ${i + 1}" /></button><button class="label-x" type="button" data-nt-act="unpick" data-index="${i}" aria-label="Remove picture"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8"/></svg></button></span>`)
    .join('')
  const add = pictures.length < MAX_PICTURES ? `<button class="nt-btn nt-pick" type="button" data-nt-act="pick"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="3" width="12" height="10" rx="1.5"/><circle cx="6" cy="7" r="1.2"/><path d="m3 12 3.5-3.5L9 11l2-2 2 2"/></svg>Add picture</button>` : ''
  return `${items ? `<div class="attached">${items}</div>` : ''}${add}`
}

/** Opens the page over everything; the draft stays while the panel lives, so Esc loses nothing. */
export function makeComposer(): (setup: ComposerSetup) => void {
  let draft: Draft | null = null
  let more = false
  return (setup) => {
    const host = document.createElement('div')
    host.className = 'nt-host'
    document.body.append(host)
    let current = draft ?? emptyDraft(setup)
    let problem: string | null = null
    let busy = false
    const paint = (focus: string | null): void => {
      host.innerHTML = composerHtml(current, setup, more, problem, busy)
      if (focus) host.querySelector<HTMLElement>(`[data-nt="${focus}"]`)?.focus()
    }
    const paintPictures = (): void => {
      const tray = host.querySelector('.nt-pics')
      if (tray) tray.innerHTML = picturesHtml(current.pictures)
      const button = host.querySelector<HTMLButtonElement>('[data-nt-act="create"]')
      if (button) button.disabled = busy || !ready(current)
    }
    const addPictures = async (files: readonly File[]): Promise<void> => {
      for (const file of files.filter((f) => f.type.startsWith('image/')).slice(0, MAX_PICTURES - current.pictures.length)) {
        let src: string
        try {
          src = await setup.shrink(file)
        } catch {
          problem = 'That picture could not be read.'
          paint(null)
          continue
        }
        const item: Picture = { src, id: null }
        current = { ...current, pictures: [...current.pictures, item] }
        paintPictures()
        setup.upload(src).then(
          (id) => {
            current = { ...current, pictures: id ? current.pictures.map((p) => (p === item ? { ...p, id } : p)) : current.pictures.filter((p) => p !== item) }
            paintPictures()
          },
          (error: unknown) => {
            current = { ...current, pictures: current.pictures.filter((p) => p !== item) }
            problem = error instanceof Error ? error.message : 'Could not add the picture.'
            paint(null)
          }
        )
      }
    }
    const close = (): void => {
      draft = current.title || current.description || current.pictures.length ? current : null
      host.remove()
      document.removeEventListener('keydown', keys, true)
    }
    const create = (): void => {
      if (busy || !ready(current)) return
      busy = true
      problem = null
      paint(null)
      setup.create(current).then(
        () => {
          busy = false
          draft = null
          if (!more) return close()
          current = { ...emptyDraft(setup), status: current.status, project: current.project, assignee: current.assignee }
          paint('title')
        },
        (error: unknown) => {
          busy = false
          problem = error instanceof Error ? error.message : 'Could not create the to-do.'
          paint('title')
        }
      )
    }
    const keys = (event: KeyboardEvent): void => {
      // A picture open over the page takes the keys first.
      if (document.querySelector('.picture')) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        close()
      } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault()
        create()
      } else if (event.key === 'Enter' && event.target instanceof HTMLElement && event.target.dataset.nt === 'title' && !event.isComposing) {
        event.preventDefault()
        host.querySelector<HTMLElement>('[data-nt="description"]')?.focus()
      }
    }
    document.addEventListener('keydown', keys, true)
    host.addEventListener('input', (event) => {
      const el = event.target
      if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement)) return
      const key = el.dataset.nt
      if (key === 'more' && el instanceof HTMLInputElement) more = el.checked
      else if (key === 'priority') current = { ...current, priority: (el.value || null) as Priority | null }
      else if (key === 'status') current = { ...current, status: el.value as Status }
      else if (key === 'title' || key === 'description' || key === 'assignee' || key === 'project' || key === 'tags') current = { ...current, [key]: el.value }
      const button = host.querySelector<HTMLButtonElement>('[data-nt-act="create"]')
      if (button) button.disabled = busy || !ready(current)
      if (el instanceof HTMLTextAreaElement) grow(el)
    })
    host.addEventListener('click', (event) => {
      const act = (event.target as HTMLElement).closest<HTMLElement>('[data-nt-act]')?.dataset.ntAct
      if (act === 'close') close()
      if (act === 'create') create()
      if (act === 'pick') {
        const input = document.createElement('input')
        input.type = 'file'
        input.accept = 'image/*'
        input.multiple = true
        input.addEventListener('change', () => void addPictures([...(input.files ?? [])]))
        input.click()
      }
      const pick = (event.target as HTMLElement).closest<HTMLElement>('[data-nt-pick]')
      if (pick) {
        const value = pick.dataset.value ?? ''
        const key = pick.dataset.ntPick
        if (key === 'status') current = { ...current, status: value as Status }
        if (key === 'priority') current = { ...current, priority: value === 'none' ? null : (value as Priority) }
        if (key === 'assignee' || key === 'project') current = { ...current, [key]: value }
        const props = host.querySelector('.nt-fields')
        if (props) props.innerHTML = propsHtml(current, setup)
      }
      if (act === 'view') {
        const index = Number((event.target as HTMLElement).closest<HTMLElement>('[data-index]')?.dataset.index) || 0
        setup.view(current.pictures.map((p) => p.src), index)
      }
      if (act === 'unpick') {
        const index = Number((event.target as HTMLElement).closest<HTMLElement>('[data-index]')?.dataset.index)
        current = { ...current, pictures: current.pictures.filter((_, i) => i !== index) }
        paintPictures()
      }
    })
    host.addEventListener('paste', (event) => {
      const files = [...(event.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'))
      if (!files.length) return
      event.preventDefault()
      void addPictures(files)
    })
    host.addEventListener('dragover', (event) => {
      if ([...(event.dataTransfer?.items ?? [])].some((i) => i.kind === 'file')) event.preventDefault()
    })
    host.addEventListener('drop', (event) => {
      const files = [...(event.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith('image/'))
      if (!files.length) return
      event.preventDefault()
      void addPictures(files)
    })
    paint('title')
    const area = host.querySelector<HTMLTextAreaElement>('.nt-desc')
    if (area) grow(area)
  }
}

function grow(area: HTMLTextAreaElement): void {
  area.style.height = 'auto'
  area.style.height = `${Math.max(160, area.scrollHeight)}px`
}
