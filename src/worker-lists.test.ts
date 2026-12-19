import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { afterEach, assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import { listPath } from './listfile'
import type { Todo } from './model'
import type { ProjectInfo } from './projects'
import { parseTodoFile, type FileTodo, type RefreshSummary, type Synced } from './todofile'
import * as workerModule from './worker'

type Connected = { project: ProjectInfo; read: RefreshSummary; written: number }

const LIST = `---
kanso: list
---

## Doing
- [ ] GEN-2 Ship dark mode !high #ui acme/web#42 due:2026-12-20
  Follow the theme in every view.
  - [x] GEN-5 Theme tokens #ui
  - [ ] GEN-7 Details drawer !med @review

## Ready
- [ ] GEN-9 Rotate the token !high #security
- [ ] Water the plants
`
const ADDRESSED = LIST.replace('- [ ] Water the plants', '- [ ] GEN-10 Water the plants')

/** The file's text once `done` holds for it, or as it is after 5 s; the real debounce, as mountWorker has no fake clock. */
async function settledText(path: string, done: (text: string) => boolean): Promise<string> {
  const deadline = Date.now() + 5000
  for (;;) {
    const text = await readFile(path, 'utf8').catch(() => '')
    if (done(text) || Date.now() > deadline) return text
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

/** Past the write debounce, for asserting that nothing was written. */
const pastDebounce = (): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, 600))

let worker: TestWorker | undefined
let dir: string | undefined
afterEach(async () => {
  await worker?.deactivate()
  worker = undefined
  if (dir) await rm(dir, { recursive: true, force: true })
  dir = undefined
})

const invalid = (e: unknown): boolean => e instanceof Error && 'code' in e && e.code === 'invalid_params'
const todos = async (): Promise<Todo[]> => (await worker!.request('todos.list')) as Todo[]
const byRef = async (ref: string): Promise<Todo> => (await todos()).find((t) => t.ref === ref)!

/** A repo `gen` whose `agent/todos` holds `files`, and a worker with the project `gen` connected to it. */
async function connected(files: Record<string, string>): Promise<{ folder: string; read: RefreshSummary; project: ProjectInfo }> {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  const folder = `${dir}/gen/agent/todos`
  await mkdir(folder, { recursive: true })
  for (const [name, text] of Object.entries(files)) await writeFile(`${folder}/${name}`, text)
  const listing = {
    workspaces: [{ id: 'w0', kind: 'worktree', name: 'main', project: 'gen', projectId: 'p0', path: `${dir}/gen`, branch: 'main', hostId: 'local' }],
    truncated: false
  }
  worker = await mountWorker(workerModule, { host: mockHost({ results: { 'workspace.list': listing } }) })
  await worker.request('projects.add', { name: 'gen' })
  const { read, project } = (await worker.request('projects.connect', { name: 'gen', folder: 'agent/todos' })) as Connected
  return { folder, read, project }
}

test('a list file connects as to-dos with their fields and sub-issues; items without an address get one and nothing else changes', async () => {
  const { folder, read } = await connected({ 'todo-list.md': LIST })
  const file = `${folder}/todo-list.md`
  assert.deepEqual(read, { added: 5, updated: 0, removed: 0, errors: [] })
  const list = await todos()
  const ship = list.find((t) => t.ref === 'GEN-2')!
  assert.deepEqual(
    [ship.title, ship.status, ship.priority, ship.tags, ship.links.length, ship.description],
    ['Ship dark mode', 'doing', 'high', ['ui'], 1, 'Follow the theme in every view.']
  )
  const tokens = list.find((t) => t.ref === 'GEN-5')!
  const drawer = list.find((t) => t.ref === 'GEN-7')!
  assert.deepEqual([tokens.status, tokens.parentId], ['done', ship.id])
  assert.deepEqual([drawer.status, drawer.priority, drawer.parentId], ['review', 'med', ship.id])
  assert.deepEqual([(await byRef('GEN-9')).status, (await byRef('GEN-10')).title], ['ready', 'Water the plants'])

  assert.equal(await readFile(file, 'utf8'), ADDRESSED)
  const records = worker!.host.data().storage.files as Synced
  assert.equal(records[listPath(file, 'GEN-2')].extra, 'due: 2026-12-20')
  assert.ok(records[listPath(file, 'GEN-10')], 'the record follows the address')
  assert.equal(listPath(file, 'new-1') in records, false)
  const drawerAt = (await worker!.request('todos.get', { ref: 'GEN-7' })) as { file?: string; list?: boolean }
  assert.deepEqual([drawerAt.file, drawerAt.list], [file, true])

  assert.deepEqual(await worker!.request('todos.refresh'), { added: 0, updated: 0, removed: 0, errors: [] })
  await pastDebounce()
  assert.equal(await readFile(file, 'utf8'), ADDRESSED, 'reading never rewrites a list')
  assert.deepEqual(await readdir(folder), ['todo-list.md'])
  assert.deepEqual(worker!.refusals, [])
})

test('Kanso edits change only their item: an outside edit to another item survives; status moves the line, delete removes it, new to-dos join the list', async () => {
  const { folder } = await connected({ 'todo-list.md': LIST })
  const file = `${folder}/todo-list.md`
  const outside = ADDRESSED.replace('Follow the theme in every view.', 'Use the system theme.')
  await writeFile(file, outside)
  const token = await byRef('GEN-9')
  await worker!.request('todos.update', { id: token.id, priority: 'low' })
  const edited = await settledText(file, (t) => t.includes('GEN-9 Rotate the token !low'))
  assert.equal(edited, outside.replace('- [ ] GEN-9 Rotate the token !high #security', '- [ ] GEN-9 Rotate the token !low #security'))
  assert.deepEqual(await worker!.request('todos.refresh'), { added: 0, updated: 1, removed: 0, errors: [] })
  assert.equal((await byRef('GEN-2')).description, 'Use the system theme.')
  assert.equal((await byRef('GEN-9')).priority, 'low')

  await worker!.request('todos.move', { id: token.id, status: 'done' })
  const moved = await settledText(file, (t) => t.includes('- [x] GEN-9'))
  assert.match(moved, /## Done\n+- \[x\] GEN-9 Rotate the token !low #security done:\d{4}-\d{2}-\d{2}\n/)
  assert.ok(moved.indexOf('## Ready') < moved.indexOf('## Done') && moved.indexOf('## Done') < moved.indexOf('GEN-9'), 'the line left Ready for the new Done section')

  await worker!.request('todos.remove', { id: (await byRef('GEN-10')).id })
  const removed = await settledText(file, (t) => !t.includes('Water the plants'))
  assert.equal(removed.includes('Water the plants'), false)
  assert.equal(removed, moved.replace('- [ ] GEN-10 Water the plants\n', ''))

  const venue = (await worker!.request('todos.add', { text: 'Book the venue +gen' })) as Todo
  assert.equal(venue.ref, 'GEN-11')
  const added = await settledText(file, (t) => t.includes('GEN-11'))
  const at = added.indexOf('- [ ] GEN-11 Book the venue')
  assert.ok(at > added.indexOf('## Ready') && at < added.indexOf('## Done'), 'a ready to-do lands in Ready')
  assert.deepEqual(await readdir(folder), ['todo-list.md'])
  assert.deepEqual(await worker!.request('todos.refresh'), { added: 0, updated: 0, removed: 0, errors: [] })
  assert.deepEqual(worker!.refusals, [])
})

test('Move to its own file takes the item out of its list into <REF>.md with the same fields', async () => {
  const { folder } = await connected({ 'todo-list.md': LIST })
  const file = `${folder}/todo-list.md`
  const ship = await byRef('GEN-2')
  assert.deepEqual(await worker!.request('todos.moveToFile', { id: ship.id }), { file: `${folder}/GEN-2.md` })
  const own = parseTodoFile(await readFile(`${folder}/GEN-2.md`, 'utf8')) as FileTodo
  assert.deepEqual(
    [own.id, own.ref, own.title, own.status, own.priority, own.tags, own.links.length, own.description, own.extra],
    [ship.id, 'GEN-2', 'Ship dark mode', 'doing', 'high', ['ui'], 1, 'Follow the theme in every view.', 'due: 2026-12-20']
  )
  assert.equal((await readFile(file, 'utf8')).includes('Ship dark mode'), false)
  const got = (await worker!.request('todos.get', { id: ship.id })) as { file: string; list?: boolean }
  assert.deepEqual([got.file, got.list], [`${folder}/GEN-2.md`, undefined])
  await assert.rejects(worker!.request('todos.moveToFile', { id: ship.id }), invalid)

  // An item changed outside since it was read is not moved over that change.
  await writeFile(file, (await readFile(file, 'utf8')).replace('Rotate the token', 'Rotate both tokens'))
  await assert.rejects(worker!.request('todos.moveToFile', { id: (await byRef('GEN-9')).id }), invalid)
  const again = (await worker!.request('todos.refresh')) as RefreshSummary
  assert.deepEqual([again.added, again.removed, again.errors], [0, 0, []])
  assert.equal((await todos()).length, 5)
  assert.deepEqual(worker!.refusals, [])
})

test('Move to its own file never takes a name that differs from a present file only in case', async () => {
  const { folder } = await connected({ 'todo-list.md': LIST, 'gen-2.md': '---\ntitle: Keep this note\n---\n' })
  const ship = await byRef('GEN-2')
  assert.deepEqual(await worker!.request('todos.moveToFile', { id: ship.id }), { file: `${folder}/GEN-2-2.md` })
  assert.match(await readFile(`${folder}/gen-2.md`, 'utf8'), /Keep this note/)
  assert.equal((parseTodoFile(await readFile(`${folder}/GEN-2-2.md`, 'utf8')) as FileTodo).title, 'Ship dark mode')
  assert.deepEqual(worker!.refusals, [])
})

test('Use as list opts a file reported as holding tasks in, and reads its items', async () => {
  const tasks = '# Tasks\n\n## Doing\n- [ ] Migrate the database #infra\n\n## Later\n- [ ] Dark mode\n'
  const { folder, project } = await connected({ 'TODO.md': tasks })
  assert.deepEqual(project.sync?.problems, [
    { file: 'TODO.md', error: 'holds 2 tasks; add "kanso: list" to its front matter to read it as a list, or split it into files', level: 'error', tasks: 2 }
  ])
  await assert.rejects(worker!.request('projects.makeList', { name: 'gen', file: 'other.md' }), invalid)
  const made = (await worker!.request('projects.makeList', { name: 'gen', file: 'TODO.md' })) as Connected
  assert.deepEqual([made.read.added, made.read.errors, made.project.sync?.problems], [2, [], []])
  assert.equal(
    await readFile(`${folder}/TODO.md`, 'utf8'),
    '---\nkanso: list\n---\n\n# Tasks\n\n## Doing\n- [ ] GEN-1 Migrate the database #infra\n\n## Later\n- [ ] GEN-2 Dark mode\n'
  )
  assert.deepEqual(
    (await todos()).map((t) => [t.ref, t.title, t.status, t.tags]).sort(),
    [['GEN-1', 'Migrate the database', 'doing', ['infra']], ['GEN-2', 'Dark mode', 'backlog', []]]
  )
  await assert.rejects(worker!.request('projects.makeList', { name: 'gen', file: 'TODO.md' }), invalid)
})

test('with two list files, new to-dos go to todo-list.md', async () => {
  const other = '---\nkanso: list\n---\n\n- [ ] GEN-1 First\n'
  const { folder } = await connected({ 'a-list.md': other, 'todo-list.md': '---\nkanso: list\n---\n\n## Ready\n- [ ] GEN-2 Second\n' })
  const third = (await worker!.request('todos.add', { text: 'Third +gen' })) as Todo
  assert.equal(third.ref, 'GEN-3')
  const text = await settledText(`${folder}/todo-list.md`, (t) => t.includes('GEN-3'))
  assert.match(text, /\n- \[ \] GEN-2 Second\n- \[ \] GEN-3 Third\n/)
  assert.equal(await readFile(`${folder}/a-list.md`, 'utf8'), other)
  assert.deepEqual((await readdir(folder)).sort(), ['a-list.md', 'todo-list.md'])
  assert.deepEqual(worker!.refusals, [])
})
