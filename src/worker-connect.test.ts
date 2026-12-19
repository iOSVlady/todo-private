import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import type { JsonValue } from 'orca'
import { afterEach, assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import type { FolderSuggestion } from './folders'
import type { Todo } from './model'
import type { ProjectInfo } from './projects'
import type { FolderStatuses, RefreshSummary } from './todofile'
import * as workerModule from './worker'

type Connected = { project: ProjectInfo; read: RefreshSummary; written: number }

/** The file's text once it matches `want`, or as it is after 5 s; the real debounce, as mountWorker has no fake clock. */
async function settledText(path: string, want: RegExp): Promise<string> {
  const deadline = Date.now() + 5000
  for (;;) {
    const text = await readFile(path, 'utf8').catch(() => '')
    if (want.test(text) || Date.now() > deadline) return text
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
const listing = (...repos: string[]) => ({
  workspaces: repos.map((project, i) => ({
    id: `w${i}`,
    kind: 'worktree',
    name: 'main',
    project,
    projectId: `p${i}`,
    path: `${dir}/${project}`,
    branch: 'main',
    hostId: 'local'
  })),
  truncated: false
})
const statusOf = (w: TestWorker): FolderStatuses => (w.host.data().storage['folders.status'] ?? {}) as FolderStatuses
const todos = async (): Promise<Todo[]> => (await worker!.request('todos.list')) as Todo[]

const FIX_LOGIN = '---\ntitle: Fix login\nassignee: sam\n---\nSafari only.\n'
const BROKEN = '---\ntitle: Broken\nstatus: whenever\ncreated: soon\n---\n'

test('connecting agent/todos imports its files under their own names, keeps unknown keys, and leaves a broken file alone', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  const folder = `${dir}/web/agent/todos`
  await mkdir(folder, { recursive: true })
  await writeFile(`${folder}/fix-login.md`, FIX_LOGIN)
  await writeFile(`${folder}/broken.md`, BROKEN)
  await writeFile(`${folder}/README.md`, '# Our to-dos\n')
  worker = await mountWorker(workerModule, { host: mockHost({ results: { 'workspace.list': listing('web') } }) })
  await worker.request('projects.add', { name: 'Web' })
  const ship = (await worker.request('todos.add', { text: 'Ship +web' })) as Todo

  const scan = (await worker.request('projects.folders', { name: 'Web' })) as { repo: string; root: string; suggestions: FolderSuggestion[] }
  assert.deepEqual([scan.repo, scan.root, scan.suggestions[0]?.path], ['web', `${dir}/web`, 'agent/todos'])

  const connected = (await worker.request('projects.connect', { name: 'Web', folder: './agent/todos/' })) as Connected
  assert.deepEqual([connected.project.repo, connected.project.folder, connected.written], ['web', 'agent/todos', 1])
  assert.deepEqual([connected.read.added, connected.read.errors.map((e) => e.file)], [1, [`${folder}/broken.md`]])
  assert.deepEqual(connected.project.sync?.problems.map((p) => p.file), ['broken.md'])
  assert.deepEqual(statusOf(worker).web.problems.map((p) => p.file), ['broken.md'])
  assert.deepEqual((await readdir(folder)).sort(), ['README.md', 'WEB-1.md', 'broken.md', 'fix-login.md'])
  assert.equal(await readFile(`${folder}/broken.md`, 'utf8'), BROKEN)
  assert.equal(await readFile(`${folder}/README.md`, 'utf8'), '# Our to-dos\n')
  const fix = (await todos()).find((t) => t.title === 'Fix login')!
  assert.equal(fix.ref, 'WEB-2')
  // Connecting leaves the file as it was; it gains front matter on its first edit in Kanso.
  assert.equal(await readFile(`${folder}/fix-login.md`, 'utf8'), FIX_LOGIN)
  assert.equal(((await worker.request('todos.get', { id: ship.id })) as { file?: string }).file, `${folder}/WEB-1.md`)
  assert.equal(((await worker.request('todos.get', { id: fix.id })) as { file?: string }).file, `${folder}/fix-login.md`)

  // Edits keep the file's name and its unknown keys.
  await worker.request('todos.update', { id: fix.id, status: 'doing' })
  const edited = await settledText(`${folder}/fix-login.md`, /\nstatus: doing\n/)
  assert.match(edited, /^---\nid: .+\nref: WEB-2\ntitle: Fix login\nstatus: doing\n/)
  assert.match(edited, /\nassignee: sam\n/)
  assert.match(edited, /Safari only\./)
  assert.deepEqual((await readdir(folder)).sort(), ['README.md', 'WEB-1.md', 'broken.md', 'fix-login.md'])
  assert.equal(await readFile(`${folder}/broken.md`, 'utf8'), BROKEN)

  // Connecting the same folder again reads it and duplicates nothing.
  const again = (await worker.request('projects.connect', { name: 'Web', folder: 'agent/todos' })) as Connected
  assert.deepEqual([again.read.added, again.read.removed, (await todos()).length], [0, 0, 2])
  assert.deepEqual(worker.refusals, [])
})

test('folders scans a repo with no project, marks a connected project\'s folder, and refuses a repo not open here', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  await mkdir(`${dir}/web/agent/todos`, { recursive: true })
  await mkdir(`${dir}/web/plans`, { recursive: true })
  await writeFile(`${dir}/web/agent/todos/fix-login.md`, FIX_LOGIN)
  worker = await mountWorker(workerModule, { host: mockHost({ results: { 'workspace.list': listing('web') } }) })
  type Scan = { repo: string; root: string; suggestions: FolderSuggestion[] }
  const paths = (s: Scan) => s.suggestions.map((f) => f.path)

  const bare = (await worker.request('projects.folders', { repo: 'web' })) as Scan
  assert.deepEqual([bare.repo, bare.root, paths(bare)], ['web', `${dir}/web`, ['agent/todos', '.kanso/todos']])

  await worker.request('projects.add', { name: 'Web', repo: 'web' })
  await worker.request('projects.add', { name: 'API', repo: 'api' })
  await worker.request('projects.connect', { name: 'Web', folder: 'plans' })
  // The empty folder shows only as the current one, of the project connected to this repo.
  assert.ok(paths((await worker.request('projects.folders', { repo: 'web', name: 'Web' })) as Scan).includes('plans'))
  assert.ok(paths((await worker.request('projects.folders', { name: 'Web' })) as Scan).includes('plans'))
  assert.deepEqual(paths((await worker.request('projects.folders', { repo: 'web', name: 'API' })) as Scan), ['agent/todos', '.kanso/todos'])

  await assert.rejects(
    worker.request('projects.folders', { repo: 'ops' }),
    (e: unknown) => invalid(e) && (e as Error).message.includes('ops is not open on this computer in Orca')
  )
  await assert.rejects(worker.request('projects.folders', {}), invalid)
})

test('disconnect and delete keep the files; reconnecting matches by id', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  const folder = `${dir}/web/.kanso/todos`
  worker = await mountWorker(workerModule, { host: mockHost({ results: { 'workspace.list': listing('web') } }) })
  await worker.request('todos.add', { text: 'Fix +web' })
  assert.equal(((await worker.request('projects.connect', { name: 'web' })) as Connected).written, 1)
  assert.deepEqual(await readdir(folder), ['WEB-1.md'])

  const off = (await worker.request('projects.disconnect', { name: 'web' })) as ProjectInfo
  assert.deepEqual([off.repo, off.folder, off.sync], ['web', null, null])
  assert.deepEqual([worker.host.data().storage.files, statusOf(worker)], [{}, {}])
  assert.deepEqual(await readdir(folder), ['WEB-1.md'])
  await assert.rejects(worker.request('projects.disconnect', { name: 'web' }), invalid)

  const back = (await worker.request('projects.connect', { name: 'web' })) as Connected
  assert.deepEqual([back.read.added, back.written, (await todos()).length], [0, 0, 1])

  // Connected: the to-do leaves Kanso, the file stays.
  assert.deepEqual(await worker.request('projects.remove', { name: 'web' }), { removed: 1, moved: 0 })
  await pastDebounce()
  assert.deepEqual(await readdir(folder), ['WEB-1.md'])
  assert.deepEqual(await todos(), [])
  assert.deepEqual([worker.host.data().storage.files, statusOf(worker)], [{}, {}])
  assert.deepEqual(worker.refusals, [])
})

test('connecting matches files without records by id, then by address, and reading the folder again adds no duplicates', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  const folder = `${dir}/web/agent/todos`
  await mkdir(folder, { recursive: true })
  worker = await mountWorker(workerModule, { host: mockHost({ results: { 'workspace.list': listing('web') } }) })
  const byId = (await worker.request('todos.add', { text: 'By id +web' })) as Todo
  const byAddress = (await worker.request('todos.add', { text: 'By address +web' })) as Todo
  const listed = (await worker.request('todos.add', { text: 'From the list +web' })) as Todo
  assert.deepEqual([byId.ref, byAddress.ref, listed.ref], ['WEB-1', 'WEB-2', 'WEB-3'])
  await writeFile(`${folder}/by-id.md`, `---\nid: ${byId.id}\nref: WEB-1\ntitle: By id\nstatus: ready\n---\n`)
  await writeFile(`${folder}/by-address.md`, '---\nref: WEB-2\ntitle: By address\nstatus: ready\n---\n')
  await writeFile(`${folder}/todo-list.md`, '---\nkanso: list\n---\n\n## Ready\n- [ ] WEB-3 From the list\n')

  const first = (await worker.request('projects.connect', { name: 'web', folder: 'agent/todos' })) as Connected
  assert.deepEqual([first.read.added, first.written, (await todos()).length], [0, 0, 3])
  assert.deepEqual((await todos()).map((t) => [t.id, t.project]).sort(), [[byAddress.id, 'web'], [byId.id, 'web'], [listed.id, 'web']].sort())

  // Its records are gone after a disconnect: the files are matched again, not imported a second time.
  await worker.request('projects.disconnect', { name: 'web' })
  const again = (await worker.request('projects.connect', { name: 'web', folder: 'agent/todos' })) as Connected
  assert.deepEqual([again.read.added, again.read.updated, again.written, (await todos()).length], [0, 0, 0, 3])
  assert.deepEqual((await readdir(folder)).sort(), ['by-address.md', 'by-id.md', 'todo-list.md'])
  assert.deepEqual(worker.refusals, [])
})

test('connect refuses a taken repo or folder, a folder outside the repo, a file, and a repo not open here', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  await mkdir(`${dir}/api`, { recursive: true })
  await writeFile(`${dir}/api/notes.md`, '# Notes\n')
  worker = await mountWorker(workerModule, { host: mockHost({ results: { 'workspace.list': listing('web', 'api') } }) })
  await worker.request('projects.add', { name: 'Web' })
  await worker.request('projects.add', { name: 'API', repo: 'api' })
  await worker.request('projects.add', { name: 'Docs' })
  await worker.request('projects.add', { name: 'Ops', repo: 'ops' })
  await worker.request('projects.connect', { name: 'Web' })
  for (const input of [
    { name: 'API', repo: 'web' },
    { name: 'API', repo: 'web', folder: '.kanso/todos' },
    { name: 'API', folder: '../x' },
    { name: 'API', folder: '/abs' },
    { name: 'API', folder: 'a/../b' },
    { name: 'API', folder: '.git/x' },
    { name: 'API', folder: '' },
    { name: 'API', folder: 'notes.md' },
    { name: 'Docs' },
    { name: 'Ops' },
    { name: 'Gone' },
    {}
  ] as Record<string, JsonValue>[]) {
    await assert.rejects(worker.request('projects.connect', input), (e: unknown) => (assert.ok(invalid(e), JSON.stringify(input)), true))
  }
  await assert.rejects(worker.request('projects.update', { name: 'Web', folder: 'docs' }), invalid)
  await assert.rejects(worker.request('projects.folders', { name: 'Docs' }), invalid)
  await assert.rejects(worker.request('projects.folders', { name: 'Ops' }), invalid)
  const projects = (await worker.request('projects.list')) as ProjectInfo[]
  assert.deepEqual(
    projects.map((p) => [p.name, p.repo, p.folder]),
    [['API', 'api', null], ['Docs', null, null], ['Ops', 'ops', null], ['Web', 'web', '.kanso/todos']]
  )
  assert.deepEqual(await readdir(`${dir}/api`), ['notes.md'])
})

test('Refresh is refused with no connected project, and with a project reads only its folder', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  worker = await mountWorker(workerModule, { host: mockHost({ results: { 'workspace.list': listing('web', 'api') } }) })
  await worker.request('projects.add', { name: 'web' })
  await worker.request('projects.add', { name: 'api' })
  await assert.rejects(worker.request('todos.refresh'), invalid)
  await worker.request('projects.connect', { name: 'web' })
  await assert.rejects(worker.request('todos.refresh', { project: 'api' }), invalid)
  await worker.request('projects.connect', { name: 'api' })
  await mkdir(`${dir}/web/.kanso/todos`, { recursive: true })
  await mkdir(`${dir}/api/.kanso/todos`, { recursive: true })
  await writeFile(`${dir}/web/.kanso/todos/new.md`, '---\ntitle: New in web\n---\n')
  await writeFile(`${dir}/api/.kanso/todos/other.md`, '---\ntitle: New in api\n---\n')
  assert.deepEqual(await worker.request('todos.refresh', { project: 'web' }), { added: 1, updated: 0, removed: 0, errors: [] })
  assert.deepEqual((await todos()).map((t) => [t.title, t.project]), [['New in web', 'web']])
  assert.deepEqual(await worker.request('todos.refresh'), { added: 1, updated: 0, removed: 0, errors: [] })
  assert.deepEqual((await todos()).map((t) => t.title).sort(), ['New in api', 'New in web'])
  assert.deepEqual(worker.refusals, [])
})

test('a folder deleted after a sync reads no-folder and is not created again until it is reconnected', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  const folder = `${dir}/web/.kanso/todos`
  worker = await mountWorker(workerModule, { host: mockHost({ results: { 'workspace.list': listing('web') } }) })
  const a = (await worker.request('todos.add', { text: 'Fix +web' })) as Todo
  await worker.request('projects.connect', { name: 'web' })
  await rm(folder, { recursive: true })
  await worker.request('todos.update', { id: a.id, title: 'Fix it' })
  await pastDebounce()
  await assert.rejects(readdir(folder))
  assert.equal(statusOf(worker).web.state, 'no-folder')
  assert.deepEqual(await worker.request('todos.refresh'), { added: 0, updated: 0, removed: 0, errors: [] })
  assert.deepEqual((await todos()).map((t) => t.title), ['Fix it'])
  await assert.rejects(readdir(folder))

  const back = (await worker.request('projects.connect', { name: 'web' })) as Connected
  assert.deepEqual([back.written, back.project.sync?.state], [1, 'ok'])
  assert.deepEqual(await readdir(folder), ['WEB-1.md'])
})

test('migration: the old files setting or file records connect .kanso/todos without rewriting a file', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  const folder = `${dir}/web/.kanso/todos`
  const results = { 'workspace.list': listing('web') }
  worker = await mountWorker(workerModule, { host: mockHost({ results }) })
  await worker.request('todos.add', { text: 'Fix +web' })
  await worker.request('projects.connect', { name: 'web' })
  const { projects, ...rest } = worker.host.data().storage
  await worker.deactivate()
  worker = undefined
  // As an older version left it: no folder, no migration flag, no status.
  const old = Object.fromEntries(Object.entries(rest).filter(([key]) => key !== 'folders.migrated' && key !== 'folders.status'))
  const before = { ...old, projects: (projects as Record<string, JsonValue>[]).map((p) => ({ ...p, repo: null, folder: null })) } as Record<string, JsonValue>
  // Bumping only `updated` changes no hash: a rewrite would put it back.
  const text = (await readFile(`${folder}/WEB-1.md`, 'utf8')).replace(/\nupdated: .*\n/, '\nupdated: 2020-01-01T00:00:00.000Z\n')
  await writeFile(`${folder}/WEB-1.md`, text)

  const connected = async (w: TestWorker): Promise<unknown[][]> =>
    ((await w.request('projects.list')) as ProjectInfo[]).map((p) => [p.name, p.repo, p.folder])

  for (const settings of [{ 'storage.mode': 'files' }, {}] as Record<string, JsonValue>[]) {
    worker = await mountWorker(workerModule, { host: mockHost({ results, settings, storage: before }) })
    assert.deepEqual(await connected(worker), [['web', 'web', '.kanso/todos']], JSON.stringify(settings))
    assert.deepEqual(await worker.request('todos.refresh'), { added: 0, updated: 0, removed: 0, errors: [] })
    await pastDebounce()
    assert.equal(await readFile(`${folder}/WEB-1.md`, 'utf8'), text)
    assert.equal(worker.host.data().storage['folders.migrated'], true)
    await worker.deactivate()
    worker = undefined
  }

  // The setting alone, with nothing written yet, connects the folder and writes it.
  await rm(folder, { recursive: true })
  worker = await mountWorker(workerModule, { host: mockHost({ results, settings: { 'storage.mode': 'files' }, storage: { ...before, files: {} } }) })
  assert.deepEqual(await connected(worker), [['web', 'web', '.kanso/todos']])
  assert.match(await settledText(`${folder}/WEB-1.md`, /ref: WEB-1/), /\nref: WEB-1\n/)
  await worker.deactivate()

  // Neither: nothing is connected.
  worker = await mountWorker(workerModule, { host: mockHost({ results, storage: { ...before, files: {} } }) })
  assert.deepEqual(await connected(worker), [['web', null, null]])
  assert.equal(worker.host.data().storage['folders.migrated'], true)
})

test('projects.convert pastes the brief for the files that need converting into a running agent', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  const folder = `${dir}/web/agent/todos`
  await mkdir(folder, { recursive: true })
  await writeFile(`${folder}/broken.md`, BROKEN)
  const agents = (p: { workspaceId: string }) => ({
    agents: p.workspaceId === 'w0' ? [{ terminalId: 'term_1', title: 'Claude', agent: 'claude', state: 'waiting', stateStartedAt: 1, sessionId: 's1' }] : []
  })
  worker = await mountWorker(workerModule, {
    host: mockHost({
      results: {
        'workspace.list': listing('web', 'api'),
        'agents.list': agents,
        'workspace.readContext': () => ({ workspaceId: 'w1', branch: 'main', displayName: 'api', terminals: [] }),
        'terminal.focus': { focused: true },
        'terminal.sendText': { accepted: true }
      }
    })
  })
  await worker.request('projects.add', { name: 'web' })
  await worker.request('projects.add', { name: 'api' })
  await worker.request('projects.connect', { name: 'web', folder: 'agent/todos' })
  await worker.request('projects.connect', { name: 'api' })

  assert.deepEqual(await worker.request('projects.convert', { name: 'web', terminalId: 'term_1' }), { sent: true, files: 1 })
  const chunks = worker.host.callsOf('terminal.sendText') as { terminalId: string; text: string; enter: boolean }[]
  const sent = { text: chunks.map((c) => c.text).join('') }
  assert.ok(sent.text.length > 4096, 'the brief needs more than one chunk')
  assert.ok(chunks.every((c) => c.terminalId === 'term_1' && c.text.length <= 4000))
  assert.deepEqual(chunks.map((c) => c.enter), [...chunks.slice(1).map(() => false), true])
  assert.match(sent.text, /^\x1b\[200~[\s\S]*\x1b\[201~$/)
  assert.match(sent.text, /broken\.md/)
  assert.match(sent.text, /agent\/todos/)
  assert.deepEqual(worker.host.callsOf('terminal.focus'), [{ terminalId: 'term_1' }], 'another workspace is shown first')

  for (const input of [
    { name: 'api', terminalId: 'term_1' },
    { name: 'web', terminalId: 'term_x' },
    { name: 'web' },
    { name: 'gone', terminalId: 'term_1' }
  ] as Record<string, JsonValue>[]) {
    await assert.rejects(worker.request('projects.convert', input), (e: unknown) => (assert.ok(invalid(e), JSON.stringify(input)), true))
  }
  await worker.request('projects.disconnect', { name: 'web' })
  await assert.rejects(worker.request('projects.convert', { name: 'web', terminalId: 'term_1' }), invalid)
  assert.equal(worker.host.callsOf('terminal.sendText').length, chunks.length)
  assert.equal(await readFile(`${folder}/broken.md`, 'utf8'), BROKEN)
  assert.deepEqual(worker.refusals, [])
})

test('a root todo.txt is listed with its count, imports as kebab-named files, and is listed again only once it changes', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  const folder = `${dir}/web/.kanso/todos`
  const txt = '(A) 2024-03-01 Call bank about card +finance @phone due:2024-03-05\nx 2024-03-04 2024-03-01 Renew domain +web\nBuy printer ink\n'
  await mkdir(folder, { recursive: true })
  await writeFile(`${dir}/web/TODO.txt`, txt)
  await writeFile(`${folder}/renew-domain.md`, '---\ntitle: Renew domain\n---\n')
  worker = await mountWorker(workerModule, { host: mockHost({ results: { 'workspace.list': listing('web', 'api') } }) })
  await worker.request('projects.add', { name: 'Web' })
  await worker.request('projects.add', { name: 'Api' })
  await worker.request('projects.connect', { name: 'Web' })
  assert.deepEqual(statusOf(worker).web.imports, [{ file: 'TODO.txt', tasks: 3 }])

  await assert.rejects(worker.request('projects.importTodoTxt', { name: 'Web', file: 'other.txt' }), invalid)
  await assert.rejects(worker.request('projects.importTodoTxt', { name: 'Api', file: 'TODO.txt' }), invalid)

  const done = (await worker.request('projects.importTodoTxt', { name: 'Web', file: 'TODO.txt' })) as Connected
  assert.deepEqual([done.read.added, done.project.sync?.imports], [3, undefined])
  assert.deepEqual((await readdir(folder)).sort(), ['buy-printer-ink.md', 'call-bank-about-card.md', 'renew-domain-2.md', 'renew-domain.md'])
  assert.equal(await readFile(`${dir}/web/TODO.txt`, 'utf8'), txt)
  const call = await readFile(`${folder}/call-bank-about-card.md`, 'utf8')
  assert.match(call, /\nref: WEB-\d+\n/)
  assert.match(call, /\npriority: high\n/)
  assert.match(call, /\ndue: 2024-03-05\n/)
  assert.match(call, /## Notes\n\nSource: TODO\.txt\n/)
  assert.match(await readFile(`${folder}/renew-domain-2.md`, 'utf8'), /\nstatus: done\n/)

  await worker.request('todos.refresh', { project: 'Web' })
  assert.equal(statusOf(worker).web.imports, undefined)
  await assert.rejects(worker.request('projects.importTodoTxt', { name: 'Web', file: 'TODO.txt' }), invalid)
  await writeFile(`${dir}/web/TODO.txt`, `${txt}Pay rent\n`)
  await worker.request('todos.refresh', { project: 'Web' })
  assert.deepEqual(statusOf(worker).web.imports, [{ file: 'TODO.txt', tasks: 4 }])
})

test('a .md the folder .kansoignore lists is never read', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  const folder = `${dir}/web/.kanso/todos`
  await mkdir(folder, { recursive: true })
  await writeFile(`${folder}/fix-login.md`, FIX_LOGIN)
  await writeFile(`${folder}/plan.md`, '- [ ] one\n- [ ] two\n')
  await writeFile(`${folder}/.kansoignore`, '# lists\nPlan.md\n')
  worker = await mountWorker(workerModule, { host: mockHost({ results: { 'workspace.list': listing('web') } }) })
  await worker.request('projects.add', { name: 'web' })
  const connected = (await worker.request('projects.connect', { name: 'web' })) as Connected
  assert.deepEqual([connected.read.added, connected.read.errors], [1, []])
  assert.deepEqual((await todos()).map((t) => t.title), ['Fix login'])
  assert.equal(await readFile(`${folder}/plan.md`, 'utf8'), '- [ ] one\n- [ ] two\n')
})

test('projects.setup connects an empty repo folder and pastes the setup brief into a running agent', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  await mkdir(`${dir}/web`, { recursive: true })
  worker = await mountWorker(workerModule, {
    host: mockHost({
      results: {
        'workspace.list': listing('web'),
        'agents.list': { agents: [{ terminalId: 'term_1', title: 'Claude', agent: 'claude', state: 'waiting', stateStartedAt: 1, sessionId: 's1' }] },
        'workspace.readContext': () => ({ workspaceId: 'w0', branch: 'main', displayName: 'web', terminals: [{ id: 'term_1' }] }),
        'terminal.sendText': { accepted: true }
      }
    })
  })
  await worker.request('projects.add', { name: 'web' })
  await assert.rejects(worker.request('projects.setup', { name: 'web', folder: 'agent/todos', terminalId: 'term_x' }), invalid)
  assert.equal(statusOf(worker).web, undefined, 'a refused setup connects nothing')

  const done = (await worker.request('projects.setup', { name: 'web', folder: 'agent/todos', terminalId: 'term_1' })) as Connected & { sent: boolean }
  assert.deepEqual([done.project.folder, done.read.added, done.sent], ['agent/todos', 0, true])
  const chunks = worker.host.callsOf('terminal.sendText') as { terminalId: string; text: string; enter: boolean }[]
  assert.ok(chunks.length > 1, 'the brief needs more than one chunk')
  assert.deepEqual(chunks.map((c) => c.enter), [...chunks.slice(1).map(() => false), true])
  const text = chunks.map((c) => c.text).join('')
  assert.match(text, /^\x1b\[200~# Set up to-do files[\s\S]*\x1b\[201~$/)
  assert.ok(text.includes('`agent/todos` (project **web**)'))

  for (const input of [{ name: 'gone', terminalId: 'term_1' }, { name: 'web' }] as Record<string, JsonValue>[]) {
    await assert.rejects(worker.request('projects.setup', input), invalid)
  }
  assert.deepEqual(worker.refusals, [])
})

test('todos.openFile opens the file in its checkout and refuses a to-do without one', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  const folder = `${dir}/web/agent/todos`
  await mkdir(folder, { recursive: true })
  await writeFile(`${folder}/fix-login.md`, FIX_LOGIN)
  worker = await mountWorker(workerModule, {
    host: mockHost({ results: { 'workspace.list': listing('api', 'web'), 'editor.open': { opened: true } } })
  })
  await worker.request('projects.add', { name: 'web' })
  await worker.request('projects.connect', { name: 'web', folder: 'agent/todos' })
  const fix = (await todos()).find((t) => t.title === 'Fix login')!
  assert.deepEqual(await worker.request('todos.openFile', { id: fix.id }), { opened: true })
  assert.deepEqual(worker.host.callsOf('editor.open'), [{ workspaceId: 'w1', path: 'agent/todos/fix-login.md' }])

  const local = (await worker.request('todos.add', { text: 'Call sam' })) as Todo
  await assert.rejects(worker.request('todos.openFile', { id: local.id }), invalid)
  assert.equal(worker.host.callsOf('editor.open').length, 1)
})

test('addresses read from a connected folder are kept as written, and an edit leaves the file’s ref', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  const folder = `${dir}/prefix-test/todos`
  await mkdir(folder, { recursive: true })
  await writeFile(`${folder}/task-one.md`, '---\nref: TASK-1\ntitle: One\n---\n')
  const listText = '---\nkanso: list\n---\n\n## Ready\n- [ ] TASK-2 Two\n'
  await writeFile(`${folder}/list.md`, listText)
  worker = await mountWorker(workerModule, { host: mockHost({ results: { 'workspace.list': listing('prefix-test') } }) })
  await worker.request('projects.add', { name: 'Prefix Test' })
  await worker.request('projects.connect', { name: 'Prefix Test', repo: 'prefix-test', folder: 'todos' })

  const refs = Object.fromEntries((await todos()).map((t) => [t.title, t.ref]))
  assert.deepEqual(refs, { One: 'TASK-1', Two: 'TASK-2' })
  const one = (await todos()).find((t) => t.title === 'One')!
  await worker.request('todos.update', { id: one.id, status: 'doing' })
  const edited = await settledText(`${folder}/task-one.md`, /\nstatus: doing\n/)
  assert.match(edited, /\nref: TASK-1\n/)
  assert.match(edited, /\nstatus: doing\n/)
  assert.equal(await readFile(`${folder}/list.md`, 'utf8'), listText)
})

test('a config prefix applies on connect; Settings writes it back keeping the config’s keys and order', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  const folder = `${dir}/acme/todos`
  await mkdir(folder, { recursive: true })
  await writeFile(`${folder}/one.md`, '---\ntitle: One\n---\n')
  await mkdir(`${dir}/acme/.kanso`, { recursive: true })
  const config = `${dir}/acme/.kanso/config.json`
  await writeFile(config, '{\n  "todos": "todos",\n  "other": true,\n  "prefix": "TASK"\n}\n')
  worker = await mountWorker(workerModule, { host: mockHost({ results: { 'workspace.list': listing('acme') } }) })
  await worker.request('projects.add', { name: 'Acme' })
  await worker.request('projects.connect', { name: 'Acme', folder: 'todos' })

  assert.equal((await todos())[0].ref, 'TASK-1')
  const saved = (await worker.request('projects.setPrefix', { name: 'Acme', prefix: 'TD' })) as { name: string; prefix: string; next: number }
  assert.deepEqual(saved, { name: 'Acme', prefix: 'TD', next: 1 })
  assert.equal(await readFile(config, 'utf8'), '{\n  "todos": "todos",\n  "other": true,\n  "prefix": "TD"\n}\n')
  assert.equal(((await worker.request('todos.add', { text: 'New +Acme' })) as Todo).ref, 'TD-1')
  assert.deepEqual(worker.refusals, [])
})

test('a config prefix used by another project is a folder problem, not a renumbering', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  await mkdir(`${dir}/acme/todos`, { recursive: true })
  await mkdir(`${dir}/acme/.kanso`, { recursive: true })
  await writeFile(`${dir}/acme/.kanso/config.json`, '{ "todos": "todos", "prefix": "TASK" }')
  worker = await mountWorker(workerModule, { host: mockHost({ results: { 'workspace.list': listing('acme') } }) })
  await worker.request('projects.add', { name: 'Acme' })
  await worker.request('projects.add', { name: 'Other' })
  await worker.request('projects.setPrefix', { name: 'Other', prefix: 'TASK' })
  const connected = (await worker.request('projects.connect', { name: 'Acme', folder: 'todos' })) as Connected
  const problem = connected.project.sync?.problems.find((p) => p.file === '.kanso/config.json')
  assert.equal(problem?.level, 'error')
  assert.match(problem?.error ?? '', /used by other/)
})

test('a to-do read back after its project was re-created keeps its retired-prefix address through an outside edit', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  const folder = `${dir}/fix-test/todos`
  await mkdir(folder, { recursive: true })
  const file = `${folder}/FT-1.md`
  await writeFile(file, '---\nref: FT-1\ntitle: One\n---\n')
  worker = await mountWorker(workerModule, { host: mockHost({ results: { 'workspace.list': listing('fix-test') } }) })
  await worker.request('projects.add', { name: 'Fix Test' })
  await worker.request('projects.connect', { name: 'Fix Test', repo: 'fix-test', folder: 'todos' })
  const before = (await todos())[0]
  assert.deepEqual([before.project, before.ref], ['Fix Test', 'FT-1'])

  await worker.request('projects.remove', { name: 'Fix Test' })
  assert.deepEqual(await todos(), [], 'a connected project’s to-dos leave Kanso; its files stay')
  await worker.request('projects.add', { name: 'Fix Test' })
  await worker.request('projects.connect', { name: 'Fix Test', repo: 'fix-test', folder: 'todos' })
  const after = await todos()
  assert.deepEqual(after.map((t) => [t.project, t.ref]), [['Fix Test', 'FT-1']], 'the file is read back, not renamed')

  // An outside edit and then a Kanso write keep the file's address.
  await writeFile(file, '---\nref: FT-1\ntitle: One\nstatus: doing\n---\n')
  await worker.request('todos.refresh')
  assert.equal((await todos())[0].ref, 'FT-1')
  await worker.request('todos.update', { id: after[0].id, status: 'review' })
  const written = await settledText(file, /\nstatus: review\n/)
  assert.match(written, /\nref: FT-1\n/)
  assert.equal((await todos())[0].ref, 'FT-1')
  assert.deepEqual(worker.refusals, [])
})
