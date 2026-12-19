import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { afterEach, assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import type { Todo } from './model'
import type { ProjectInfo } from './projects'
import type { Conflict, RefreshSummary } from './todofile'
import * as workerModule from './worker'

/** The folder's files once the debounced writes match `want`, or as they are after 5 s. */
async function settledFiles(folder: string, want: string[]): Promise<string[]> {
  const deadline = Date.now() + 5000
  for (;;) {
    const have = (await readdir(folder).catch(() => [] as string[])).sort()
    if (have.join() === want.join() || Date.now() > deadline) return have
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

const wait = (ms: number): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, ms))

/** Waits for `done` to hold, at most 8 s: the real poller and debounced writes, as mountWorker has no fake clock. */
async function until(done: () => Promise<boolean> | boolean, why: string): Promise<void> {
  const deadline = Date.now() + 8000
  while (!(await done())) {
    if (Date.now() > deadline) assert.fail(`timed out: ${why}`)
    await wait(50)
  }
}

let worker: TestWorker | undefined
let dir: string | undefined
afterEach(async () => {
  await worker?.deactivate()
  if (dir) await rm(dir, { recursive: true, force: true })
  dir = undefined
})

const invalid = (e: unknown): boolean => e instanceof Error && 'code' in e && e.code === 'invalid_params'
const conflicts = (): Record<string, Conflict> =>
  (worker!.host.data().storage['folders.conflicts'] as Record<string, Conflict> | undefined) ?? {}
const listing = (path: string, project = 'web') => ({
  workspaces: [{ id: 'wt1', kind: 'worktree', name: 'main', project, projectId: 'p1', path, branch: 'main', hostId: 'local' }],
  truncated: false
})

test('every to-do gets a per-project ref; old ones are migrated oldest first; todos.get finds either way', async () => {
  const stored = [
    { id: 'b', title: 'Newer', project: 'web', createdAt: 2 },
    { id: 'a', title: 'Older', project: 'web', createdAt: 1 }
  ]
  worker = await mountWorker(workerModule, { host: mockHost({ storage: { todos: stored } }) })
  const added = (await worker.request('todos.add', { text: 'Third +Web' })) as Todo
  const loose = (await worker.request('todos.add', { text: 'Loose' })) as Todo
  assert.equal(added.ref, 'WEB-3')
  assert.equal(loose.ref, 'K-1')
  const list = (await worker.request('todos.list')) as Todo[]
  assert.deepEqual(Object.fromEntries(list.map((t) => [t.id, t.ref])), { a: 'WEB-1', b: 'WEB-2', [added.id]: 'WEB-3', [loose.id]: 'K-1' })

  assert.equal(((await worker.request('todos.get', { ref: 'web-2' })) as Todo).id, 'b')
  assert.equal(((await worker.request('todos.get', { id: 'a' })) as Todo).ref, 'WEB-1')
  assert.equal('file' in ((await worker.request('todos.get', { ref: 'WEB-1' })) as object), false)
  const moved = (await worker.request('todos.update', { id: 'a', project: 'api' })) as Todo
  assert.equal(moved.ref, 'API-1')
  const bad: Record<string, string>[] = [{}, { ref: 'WEB-1' }, { id: 'missing' }]
  for (const input of bad) await assert.rejects(worker.request('todos.get', input), invalid)
  await assert.rejects(worker.request('todos.refresh'), invalid)
})

test('send to session: lists running agents everywhere, pastes the hand-off (showing another workspace first), links the session', async () => {
  const agents = (p: { workspaceId: string }) => ({
    agents:
      p.workspaceId === 'wt1'
        ? [
            { terminalId: 'term_1', title: 'Claude', agent: 'claude', state: 'waiting', stateStartedAt: 1, sessionId: 's1' },
            { terminalId: null, title: null, agent: 'codex', state: 'done', stateStartedAt: 1 }
          ]
        : []
  })
  let focused = ['term_1']
  worker = await mountWorker(workerModule, {
    host: mockHost({
      results: {
        'workspace.list': listing('/src/web'),
        'agents.list': agents,
        'workspace.readContext': () => ({ workspaceId: 'wt1', branch: 'main', displayName: 'web', terminals: focused.map((id) => ({ id })) }),
        'terminal.focus': { focused: true },
        'terminal.sendText': { accepted: true }
      }
    })
  })
  assert.deepEqual(await worker.request('agents.running'), [
    { terminalId: 'term_1', agent: 'claude', title: 'Claude', state: 'waiting', workspaceId: 'wt1', workspace: 'web', branch: 'main' }
  ])
  const a = (await worker.request('todos.add', { text: 'Fix login +web' })) as Todo
  await worker.request('todos.update', { id: a.id, description: 'Line one\nLine two' })
  const sent = (await worker.request('todos.send', { id: a.id, terminalId: 'term_1' })) as Todo
  assert.deepEqual(worker.host.callsOf('terminal.sendText'), [
    { terminalId: 'term_1', text: '\x1b[200~Private Todo to-do WEB-1: Fix login\r\rLine one\rLine two\x1b[201~', enter: true }
  ])
  assert.deepEqual(worker.host.callsOf('terminal.focus'), [], 'already in the focused workspace')
  assert.equal(sent.status, 'doing')
  assert.deepEqual(
    sent.sessions.map(({ at: _, ...s }) => s),
    [{ workspaceId: 'wt1', workspace: 'web', branch: 'main', agent: 'claude', terminalId: 'term_1', sessionId: 's1', state: 'working' }]
  )
  focused = []
  await worker.request('todos.send', { id: a.id, terminalId: 'term_1' })
  assert.deepEqual(worker.host.callsOf('terminal.focus'), [{ terminalId: 'term_1' }], 'another workspace is shown first')
  await assert.rejects(worker.request('todos.send', { id: a.id, terminalId: 'term_x' }), invalid)
  await assert.rejects(worker.request('todos.send', { id: a.id }), invalid)
  assert.deepEqual(worker.refusals, [])
})

test('a connected project writes <REF>.md in its folder, Refresh reads edits and deletions back, and file names are kept', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  const todos = `${dir}/.kanso/todos`
  worker = await mountWorker(workerModule, { host: mockHost({ results: { 'workspace.list': listing(dir) } }) })
  const a = (await worker.request('todos.add', { text: 'Fix: login #auth +web' })) as Todo
  await worker.request('todos.add', { text: 'Second +web' })
  await worker.request('todos.add', { text: 'Not in a repo' })
  const connected = (await worker.request('projects.connect', { name: 'web' })) as { project: ProjectInfo; read: RefreshSummary; written: number }
  assert.deepEqual([connected.project.repo, connected.project.folder, connected.project.sync?.state, connected.written], ['web', '.kanso/todos', 'ok', 2])
  assert.deepEqual(connected.read, { added: 0, updated: 0, removed: 0, errors: [] })
  assert.deepEqual((await readdir(todos)).sort(), ['WEB-1.md', 'WEB-2.md'])
  const text = await readFile(`${todos}/WEB-1.md`, 'utf8')
  assert.match(text, /^---\nid: .+\nref: WEB-1\ntitle: "Fix: login"\nstatus: ready\npriority:\nlabels: \[auth\]\n/)
  assert.equal(((await worker.request('todos.get', { ref: 'WEB-1' })) as { file?: string }).file, `${todos}/WEB-1.md`)

  await writeFile(
    `${todos}/WEB-1.md`,
    `${text.replace('status: ready', 'status: review')}\nRepro steps\n\n## Notes\n\nfrom the file\n`
  )
  await rm(`${todos}/WEB-2.md`)
  await writeFile(`${todos}/idea.md`, '---\ntitle: From an agent\n---\n')
  assert.deepEqual(await worker.request('todos.refresh'), { added: 1, updated: 1, removed: 1, errors: [] })
  const list = (await worker.request('todos.list')) as Todo[]
  assert.deepEqual(list.map((t) => [t.ref, t.title, t.status]).sort(), [
    ['K-1', 'Not in a repo', 'ready'],
    ['WEB-1', 'Fix: login', 'review'],
    ['WEB-3', 'From an agent', 'ready']
  ])
  const updated = list.find((t) => t.id === a.id)!
  assert.equal(updated.description, 'Repro steps')
  assert.equal(updated.notes, 'from the file')
  // The agent's file keeps its name and its bytes until it changes in Kanso.
  assert.deepEqual(await settledFiles(todos, ['WEB-1.md', 'idea.md']), ['WEB-1.md', 'idea.md'])
  assert.equal(await readFile(`${todos}/idea.md`, 'utf8'), '---\ntitle: From an agent\n---\n')
  const idea = list.find((t) => t.ref === 'WEB-3')!
  assert.equal(((await worker.request('todos.get', { id: idea.id })) as { file?: string }).file, `${todos}/idea.md`)

  await worker.request('todos.update', { id: a.id, project: null })
  await worker.request('todos.refresh')
  assert.deepEqual(await settledFiles(todos, ['idea.md']), ['idea.md'])
  assert.deepEqual(await worker.request('todos.refresh'), { added: 0, updated: 0, removed: 0, errors: [] })
  assert.deepEqual(worker.refusals, [])
})

test('connecting never rewrites files already in the folder; a Kanso edit writes only that file', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  const docs = `${dir}/docs`
  await mkdir(docs, { recursive: true })
  const plain = '# Launch checklist\n\nBook the venue first.\n'
  const fronted = '---\ntitle: Ship docs\nowner: sam\n---\nWrite the guide.\n'
  await writeFile(`${docs}/launch-checklist.md`, plain)
  await writeFile(`${docs}/ship-docs.md`, fronted)
  const unchanged = async (why: string, files = ['launch-checklist.md', 'ship-docs.md']): Promise<void> => {
    for (const name of files) assert.equal(await readFile(`${docs}/${name}`, 'utf8'), name === 'ship-docs.md' ? fronted : plain, `${name} ${why}`)
  }
  worker = await mountWorker(workerModule, { host: mockHost({ results: { 'workspace.list': listing(dir) } }) })
  const own = (await worker.request('todos.add', { text: 'Release notes +web' })) as Todo
  const connected = (await worker.request('projects.connect', { name: 'web', folder: 'docs' })) as { project: ProjectInfo; read: RefreshSummary; written: number }
  assert.deepEqual(connected.read, { added: 2, updated: 0, removed: 0, errors: [] })
  assert.deepEqual([connected.written, connected.project.sync?.state, connected.project.sync?.files], [1, 'ok', 3])
  await unchanged('after connect')
  assert.deepEqual((await readdir(docs)).sort(), ['WEB-1.md', 'launch-checklist.md', 'ship-docs.md'])
  const list = (await worker.request('todos.list')) as Todo[]
  const launch = list.find((t) => t.title === 'Launch checklist')!
  const ship = list.find((t) => t.title === 'Ship docs')!
  assert.match(launch.ref, /^WEB-[23]$/)
  assert.match(ship.ref, /^WEB-[23]$/)
  assert.equal(launch.description, 'Book the venue first.')
  assert.equal(((await worker.request('todos.get', { id: launch.id })) as { file?: string }).file, `${docs}/launch-checklist.md`)

  assert.deepEqual(await worker.request('todos.refresh'), { added: 0, updated: 0, removed: 0, errors: [] })
  await unchanged('after Refresh')
  await worker.request('todos.update', { id: own.id, title: 'Release notes v2' })
  const added = (await worker.request('todos.add', { text: 'Plan the launch +web' })) as Todo
  assert.equal(added.ref, 'WEB-4')
  assert.deepEqual(await settledFiles(docs, ['WEB-1.md', 'WEB-4.md', 'launch-checklist.md', 'ship-docs.md']), ['WEB-1.md', 'WEB-4.md', 'launch-checklist.md', 'ship-docs.md'])
  assert.match(await readFile(`${docs}/WEB-1.md`, 'utf8'), /\ntitle: Release notes v2\n/)
  await unchanged('after a sync pass')

  await worker.request('todos.update', { id: ship.id, status: 'doing' })
  await worker.request('todos.refresh')
  const text = await readFile(`${docs}/ship-docs.md`, 'utf8')
  assert.match(text, new RegExp(`^---\\nid: .+\\nref: ${ship.ref}\\ntitle: Ship docs\\nstatus: doing\\n`))
  assert.match(text, /\nowner: sam\n---\n\nWrite the guide\.\n/)
  await unchanged('when another to-do is edited', ['launch-checklist.md'])
  assert.deepEqual(worker.refusals, [])
})

test('a file edited outside is read before its to-do is written: its edits stay and its status wins', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  const todos = `${dir}/.kanso/todos`
  worker = await mountWorker(workerModule, {
    host: mockHost({ results: { 'workspace.list': listing(dir), 'agent.launch': { terminalId: 'term_1' } } })
  })
  const a = (await worker.request('todos.add', { text: 'Fix login +web' })) as Todo
  await worker.request('projects.connect', { name: 'web' })
  await worker.request('todos.start', { id: a.id, workspaceId: 'wt1', agent: 'claude' })
  const file = ((await worker.request('todos.get', { id: a.id })) as { file: string }).file
  await until(async () => (await readFile(file, 'utf8')).includes('status: doing'), 'the doing status is written')
  // The agent edits the file on disk: description, a checked box, notes and `status: review`, with an `updated` older than the event that follows.
  const outside = [
    '---',
    `id: ${a.id}`,
    `ref: ${a.ref}`,
    'title: Fix login',
    'status: review',
    'priority:',
    'labels: []',
    'links: []',
    'created: 2020-01-01T00:00:00.000Z',
    'updated: 2020-01-01T00:00:00.000Z',
    'completed:',
    '---',
    '',
    'Check the callback URL on Safari.',
    '',
    '- [x] Reproduce the bug',
    '',
    '## Notes',
    '',
    'From the agent, with an older updated.',
    ''
  ].join('\n')
  await writeFile(file, outside)
  await worker.emit('agent.status.changed', {
    workspaceId: 'wt1',
    paneKey: 'pane-1',
    terminalId: 'term_1',
    state: 'done',
    receivedAt: 1,
    mainAgent: { state: 'done', stateStartedAt: 1, outcome: 'success' }
  })
  await until(
    async () => ((await worker!.request('todos.list')) as Todo[]).find((t) => t.id === a.id)?.description === 'Check the callback URL on Safari.\n\n- [x] Reproduce the bug',
    'the outside description is read'
  )
  // The agent event's write lands within the debounce: the file must keep every outside edit.
  await wait(1000)
  const text = await readFile(file, 'utf8')
  assert.match(text, /^status: review$/m)
  assert.match(text, /Check the callback URL on Safari\./)
  assert.match(text, /- \[x\] Reproduce the bug/)
  assert.match(text, /From the agent, with an older updated\./)
  const todo = (await worker.request('todos.get', { id: a.id })) as Todo
  assert.equal(todo.status, 'review')
  assert.equal(todo.description, 'Check the callback URL on Safari.\n\n- [x] Reproduce the bug')
  assert.equal(todo.notes, 'From the agent, with an older updated.')
  assert.deepEqual(conflicts(), {}, 'both sides set review: nothing to resolve')
  assert.deepEqual(await readdir(todos), ['WEB-1.md'])
  assert.deepEqual(worker.refusals, [])
})

test('an outside edit and a Kanso edit of another field are both kept; the same field keeps the file and a conflict', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  worker = await mountWorker(workerModule, { host: mockHost({ results: { 'workspace.list': listing(dir) } }) })
  const a = (await worker.request('todos.add', { text: 'Fix login +web' })) as Todo
  await worker.request('projects.connect', { name: 'web' })
  const file = ((await worker.request('todos.get', { id: a.id })) as { file: string }).file
  await until(async () => (await readFile(file, 'utf8')).includes('title: Fix login'), 'the file is written')
  await worker.request('todos.update', { id: a.id, priority: 'med' })
  await until(async () => (await readFile(file, 'utf8')).includes('priority: med'), 'an edit to an unchanged file is written')
  assert.deepEqual(conflicts(), {})

  const outside = (await readFile(file, 'utf8'))
    .replace('title: Fix login', 'title: Fix login on Safari')
    .replace(/^updated: .*$/m, 'updated: 2020-01-01T00:00:00.000Z')
  await writeFile(file, outside)
  await worker.request('todos.update', { id: a.id, priority: 'low' })
  await until(async () => (await readFile(file, 'utf8')).includes('priority: low'), 'the priority is written over the read file')
  const text = await readFile(file, 'utf8')
  assert.match(text, /^title: Fix login on Safari$/m, 'the outside title stays')
  assert.match(text, /^priority: low$/m, 'the Kanso priority is written')
  assert.deepEqual(conflicts(), {}, 'the file did not change the priority: no conflict')
  const todo = (await worker.request('todos.get', { id: a.id })) as Todo
  assert.deepEqual([todo.title, todo.priority], ['Fix login on Safari', 'low'])

  await writeFile(file, (await readFile(file, 'utf8')).replace('title: Fix login on Safari', 'title: Fix login on Safari 17'))
  await worker.request('todos.update', { id: a.id, title: 'Fix the login' })
  await until(() => a.id in conflicts(), 'the conflict is recorded')
  assert.deepEqual([conflicts()[a.id].file, conflicts()[a.id].fields, conflicts()[a.id].mine.title], [file, ['title'], 'Fix the login'])
  await until(async () => ((await worker!.request('todos.get', { id: a.id })) as Todo).title === 'Fix login on Safari 17', 'the file wins')
  assert.match(await readFile(file, 'utf8'), /^title: Fix login on Safari 17$/m, 'the same field on both sides keeps the file')
})

test('a file renamed outside is not recreated by a write; its to-do follows the new name', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  const todos = `${dir}/.kanso/todos`
  worker = await mountWorker(workerModule, { host: mockHost({ results: { 'workspace.list': listing(dir) } }) })
  const a = (await worker.request('todos.add', { text: 'Fix login +web' })) as Todo
  await worker.request('projects.connect', { name: 'web' })
  const file = ((await worker.request('todos.get', { id: a.id })) as { file: string }).file
  await until(async () => (await readFile(file, 'utf8')).includes('title: Fix login'), 'the file is written')
  const renamed = `${todos}/renamed.md`
  await rename(file, renamed)
  await worker.request('todos.update', { id: a.id, priority: 'low' })
  await wait(700)
  assert.equal(await readFile(file, 'utf8').catch(() => null), null, 'the old name is not recreated')
  await until(async () => ((await worker!.request('todos.get', { id: a.id })) as { file?: string }).file === renamed, 'the to-do follows the new name')
  assert.deepEqual(await readdir(todos), ['renamed.md'])
  assert.match(await readFile(renamed, 'utf8'), /^title: Fix login$/m)
})

test('an outside rewrite without priority or dates keeps the Kanso edit and the body, with no empty Notes heading', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  worker = await mountWorker(workerModule, { host: mockHost({ results: { 'workspace.list': listing(dir) } }) })
  const a = (await worker.request('todos.add', { text: 'Fix login +web' })) as Todo
  await worker.request('projects.connect', { name: 'web' })
  const file = ((await worker.request('todos.get', { id: a.id })) as { file: string }).file
  await until(async () => (await readFile(file, 'utf8')).includes('title: Fix login'), 'the file is written')
  // The agent rewrites the file: no priority line, no dates, a new body.
  await writeFile(file, `---\nid: ${a.id}\nref: ${a.ref}\ntitle: Fix login\nstatus: doing\n---\n\nAgent edit 2\n`)
  await worker.request('todos.update', { id: a.id, priority: 'low' })
  await until(async () => (await readFile(file, 'utf8')).includes('priority: low'), 'the Kanso priority is written over the read file')
  await wait(700)
  const text = await readFile(file, 'utf8')
  assert.match(text, /^priority: low$/m, 'the file did not change the priority: Kanso keeps its own')
  assert.match(text, /Agent edit 2/)
  assert.equal(/1970-01-01/.test(text), false, 'never the epoch')
  assert.equal(/^## Notes$/m.test(text), false, 'no heading for empty notes')
  const todo = (await worker.request('todos.get', { id: a.id })) as Todo
  assert.deepEqual([todo.priority, todo.description], ['low', 'Agent edit 2'])
  assert.ok(todo.createdAt > 0)
})

test('reading a file without created keeps Kanso’s creation date and writes no epoch date', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  const todos = `${dir}/.kanso/todos`
  await mkdir(todos, { recursive: true })
  await writeFile(`${todos}/WEB-1.md`, '---\nref: WEB-1\ntitle: Fix login\nstatus: doing\n---\n\nBody from the agent\n')
  worker = await mountWorker(workerModule, { host: mockHost({ results: { 'workspace.list': listing(dir) } }) })
  await worker.request('projects.add', { name: 'web' })
  await worker.request('projects.connect', { name: 'web' })
  const [read] = (await worker.request('todos.list')) as Todo[]
  assert.ok(read.createdAt > 0, 'reading a file without created gives the to-do Kanso’s creation date')
  // An outside edit, then a Kanso one: the merge reads the file first and writes once.
  await writeFile(`${todos}/WEB-1.md`, `---\nid: ${read.id}\nref: WEB-1\ntitle: Fix login\nstatus: doing\n---\n\nBody from the agent, longer.\n`)
  await worker.request('todos.update', { id: read.id, title: 'Fix login on Safari' })
  await until(async () => (await readFile(`${todos}/WEB-1.md`, 'utf8')).includes('title: Fix login on Safari'), 'the Kanso title is written over the read file')
  const text = await readFile(`${todos}/WEB-1.md`, 'utf8')
  assert.equal(/1970-01-01/.test(text), false, 'a file without created is not given the epoch')
  assert.match(text, /^created: \d{4}-\d{2}-\d{2}/m)
  assert.match(text, /Body from the agent, longer\./)
  const after = (await worker.request('todos.get', { id: read.id })) as Todo
  assert.equal(after.createdAt, read.createdAt)
  assert.ok(after.createdAt > 0)
})

test('a Kanso edit pending when the folder is read again survives the read', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  worker = await mountWorker(workerModule, { host: mockHost({ results: { 'workspace.list': listing(dir) } }) })
  const a = (await worker.request('todos.add', { text: 'Fix login +web' })) as Todo
  await worker.request('projects.connect', { name: 'web' })
  const file = ((await worker.request('todos.get', { id: a.id })) as { file: string }).file
  await until(async () => (await readFile(file, 'utf8')).includes('title: Fix login'), 'the file is written')
  const outside = (await readFile(file, 'utf8'))
    .replace('title: Fix login', 'title: Fix login on Safari')
    .replace(/^updated: .*$/m, 'updated: 2020-01-01T00:00:00.000Z')
  await writeFile(file, outside)
  await worker.request('todos.update', { id: a.id, priority: 'low' })
  // Refresh reads the folder before the debounced write: the read must not drop the pending edit.
  await worker.request('todos.refresh')
  await until(async () => (await readFile(file, 'utf8')).includes('priority: low'), 'the Kanso priority is written after the read')
  const text = await readFile(file, 'utf8')
  assert.match(text, /^title: Fix login on Safari$/m, 'the outside title stays')
  assert.match(text, /^priority: low$/m, 'the Kanso edit survives the read')
  assert.deepEqual(conflicts(), {})
  const todo = (await worker.request('todos.get', { id: a.id })) as Todo
  assert.deepEqual([todo.title, todo.priority], ['Fix login on Safari', 'low'])
})

test('board.open opens the large view on an empty .kanso/To-dos of the focused workspace, kept out of git and reused', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  let context: unknown = { workspaceId: 'wt1', branch: 'main', displayName: 'web', terminals: [] }
  worker = await mountWorker(workerModule, {
    host: mockHost({ results: { 'workspace.list': listing(dir), 'workspace.readContext': () => context, 'editor.open': { opened: true } } })
  })
  assert.deepEqual(await worker.request('board.open'), { opened: true })
  assert.deepEqual(worker.host.callsOf('editor.open'), [{ workspaceId: 'wt1', path: '.kanso/To-dos' }])
  assert.equal(await readFile(`${dir}/.kanso/To-dos`, 'utf8'), '')
  assert.match(await readFile(`${dir}/.kanso/.gitignore`, 'utf8'), /\nTo-dos\n\.gitignore\n$/)

  await writeFile(`${dir}/.kanso/.gitignore`, 'mine\n')
  await worker.request('board.open')
  assert.equal(await readFile(`${dir}/.kanso/.gitignore`, 'utf8'), 'mine\n', 'an existing file is never overwritten')
  assert.deepEqual((await readdir(`${dir}/.kanso`)).sort(), ['.gitignore', 'To-dos'])
  assert.equal(worker.host.callsOf('editor.open').length, 2)

  context = null
  await assert.rejects(worker.request('board.open'), invalid)
  assert.deepEqual(worker.refusals, [])
})
