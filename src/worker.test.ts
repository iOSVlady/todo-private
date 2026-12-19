import type { JsonValue } from 'orca'
import { afterEach, assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import type { Todo } from './model'
import type { Note } from './notes'
import * as workerModule from './worker'

let worker: TestWorker | undefined
afterEach(() => worker?.deactivate())

test('concurrent requests all land: none overwrites another', async () => {
  worker = await mountWorker(workerModule, { host: mockHost() })
  const titles = ['One', 'Two', 'Three', 'Four', 'Five']
  await Promise.all(titles.map((t) => worker!.request('todos.add', { text: t })))
  const list = (await worker.request('todos.list')) as Todo[]
  assert.deepEqual(list.map((t) => t.title).sort(), [...titles].sort())
})

test('update, list filters and remove, as an AI would call them', async () => {
  worker = await mountWorker(workerModule, { host: mockHost() })
  const added = (await worker.request('todos.add', { text: 'Fix login #auth !high' })) as Todo
  await worker.request('todos.add', { text: 'Write docs !low' })
  const linked = (await worker.request('todos.add', { text: 'Review acme/web#7 https://github.com/acme/web' })) as Todo
  assert.equal(linked.title, 'Review')
  assert.deepEqual(linked.links, ['https://github.com/acme/web/issues/7', 'https://github.com/acme/web'])
  await worker.request('todos.remove', { id: linked.id })

  const done = (await worker.request('todos.update', {
    id: added.id,
    status: 'done',
    tags: ['#Auth', 'web'],
    description: 'Repro:\n- [x] Safari\n- [ ] Firefox',
    notes: 'Asked Sam'
  })) as Todo
  assert.equal(done.status, 'done')
  assert.equal(typeof done.doneAt, 'number')
  assert.deepEqual(done.tags, ['auth', 'web'])
  assert.equal(done.notes, 'Asked Sam')

  const open = (await worker.request('todos.list', { filter: 'active' })) as Todo[]
  assert.deepEqual(open.map((t) => t.title), ['Write docs'])
  const high = (await worker.request('todos.list', { priority: 'high' })) as Todo[]
  assert.deepEqual(high.map((t) => t.title), ['Fix login'])

  assert.deepEqual(await worker.request('todos.clearDone'), { removed: 1 })
  assert.equal(((await worker.request('todos.list')) as Todo[]).length, 1)
  assert.deepEqual(worker.refusals, [])
})

test('bad input is refused with invalid_params and changes nothing', async () => {
  worker = await mountWorker(workerModule, { host: mockHost({ storage: { todos: [] } }) })
  for (const [name, input] of [
    ['todos.add', { text: '#only !h' }],
    ['todos.update', { id: 'missing', status: 'done' }],
    ['todos.update', { id: 'missing', description: 42 }],
    ['todos.update', { id: 'missing', priority: 'urgent' }],
    ['todos.remove', {}],
    ['todos.update', { id: 'missing', links: 'not a url' }],
    ['tags.setColor', { tag: 'auth', color: '#ff0000' }],
    ['tags.setColor', { tag: '#', color: 'green' }]
  ] as const) {
    await assert.rejects(worker.request(name, input), (e: unknown) => e instanceof Error && 'code' in e && e.code === 'invalid_params')
  }
  assert.deepEqual(await worker.request('todos.list'), [])
})

test('projects: add into one, list by project or repo, clear done in one only', async () => {
  worker = await mountWorker(workerModule, { host: mockHost() })
  const a = (await worker.request('todos.add', { text: 'Nova task https://github.com/acme/web/pull/7', project: 'Nova' })) as Todo
  const b = (await worker.request('todos.add', { text: 'Atlas task +Atlas' })) as Todo
  await worker.request('todos.add', { text: 'Loose task' })
  assert.equal(a.project, 'Nova')
  assert.equal(b.project, 'Atlas')
  const titles = async (input: { project?: string; repo?: string }): Promise<string[]> =>
    ((await worker!.request('todos.list', input)) as Todo[]).map((t) => t.title)
  assert.deepEqual(await titles({ project: 'nova' }), ['Nova task'])
  assert.deepEqual(await titles({ repo: 'acme/web' }), ['Nova task'])
  const scopes = (await worker.request('todos.projects')) as { projects: { name: string }[]; noProject: number }
  assert.deepEqual(scopes.projects.map((p) => p.name), ['Atlas', 'Nova'])
  assert.equal(scopes.noProject, 1)

  await worker.request('todos.update', { id: a.id, status: 'done' })
  await worker.request('todos.update', { id: b.id, status: 'done' })
  assert.deepEqual(await worker.request('todos.clearDone', { ids: [a.id] }), { removed: 1 })
  assert.deepEqual((await titles({})).sort(), ['Atlas task', 'Loose task'])

  // No folder: its to-dos move to No project and keep their addresses.
  assert.deepEqual(await worker.request('projects.remove', { name: 'Atlas' }), { removed: 1, moved: 1 })
  const moved = ((await worker.request('todos.list')) as Todo[]).find((t) => t.id === b.id)
  assert.deepEqual([moved?.project, moved?.ref], [null, b.ref])
})

test('an AI can pick a pastel colour for a label', async () => {
  worker = await mountWorker(workerModule, { host: mockHost() })
  assert.deepEqual(await worker.request('tags.setColor', { tag: '#Auth', color: 'green' }), { tag: 'auth', color: 'green' })
  await worker.request('tags.setColor', { tag: 'web', color: 'pink' })
  assert.deepEqual(await worker.request('tags.colors'), { auth: 'green', web: 'pink' })
})

test('dragging through todos.move reorders and changes status', async () => {
  worker = await mountWorker(workerModule, { host: mockHost() })
  const a = (await worker.request('todos.add', { text: 'A' })) as Todo
  const b = (await worker.request('todos.add', { text: 'B' })) as Todo
  await worker.request('todos.move', { id: b.id, beforeId: a.id })
  assert.deepEqual(((await worker.request('todos.list')) as Todo[]).map((t) => t.title), ['B', 'A'])
  const moved = (await worker.request('todos.move', { id: a.id, status: 'doing' })) as Todo
  assert.equal(moved.status, 'doing')
  await assert.rejects(worker.request('todos.move', { id: a.id, status: 'later' }))
})

test('todos.removeAll with scope none deletes only to-dos without a project and keeps their sub-issues', async () => {
  worker = await mountWorker(workerModule, { host: mockHost() })
  const parent = (await worker.request('todos.add', { text: 'Loose parent' })) as Todo
  const loose = (await worker.request('todos.add', { text: 'Loose task' })) as Todo
  const child = (await worker.request('todos.add', { text: 'Web child', project: 'web', parent: parent.id })) as Todo
  const kept = (await worker.request('todos.add', { text: 'Kept task', project: 'web' })) as Todo
  assert.equal(child.parentId, parent.id)
  const badScopes: JsonValue[] = [{}, { scope: 'all' }, { scope: 'project:web' }]
  for (const input of badScopes) {
    await assert.rejects(worker.request('todos.removeAll', input), (e: unknown) => e instanceof Error && 'code' in e && e.code === 'invalid_params')
  }
  assert.deepEqual(await worker.request('todos.removeAll', { scope: 'none' }), { removed: 2 })
  const left = (await worker.request('todos.list')) as Todo[]
  assert.deepEqual(left.map((t) => [t.id, t.project, t.parentId]).sort(), [[child.id, 'web', null], [kept.id, 'web', null]].sort())
  assert.ok(!left.some((t) => t.id === parent.id || t.id === loose.id))
  assert.deepEqual(worker.refusals, [])
})

test('a list past one key is saved in parts and loads back whole', async () => {
  const stored = Array.from({ length: 40 }, (_, i) => ({
    id: `t${i}`,
    ref: `WEB-${i + 1}`,
    title: `Task ${i}`,
    status: 'ready',
    description: 'x'.repeat(10_000)
  }))
  worker = await mountWorker(workerModule, { host: mockHost({ storage: { todos: stored } }) })
  assert.equal(((await worker.request('todos.list')) as Todo[]).length, 40)
  await worker.request('todos.update', { id: 't0', status: 'doing' })
  const data = worker.host.data().storage
  const index = data.todos
  assert.ok(typeof index === 'object' && index !== null && !Array.isArray(index) && 'chunked' in index)
  assert.ok(Object.keys(data).filter((key) => key.startsWith('todos.')).length > 1, 'the list spans several keys')
  await worker.deactivate()
  worker = await mountWorker(workerModule, { host: mockHost({ storage: data as Record<string, JsonValue> }) })
  const back = (await worker.request('todos.list')) as Todo[]
  assert.deepEqual([back.length, back.find((t) => t.id === 't0')?.status], [40, 'doing'])
})

test('the status bar item follows every change', async () => {
  worker = await mountWorker(workerModule, { host: mockHost() })
  await worker.request('todos.add', { text: 'One' })
  const added = (await worker.request('todos.add', { text: 'Two' })) as Todo
  await worker.request('todos.update', { id: added.id, status: 'doing' })
  // The status bar updates after each write; let requests round-trip until it catches up.
  const last = (): { id?: string; text?: string } | undefined =>
    (worker!.host.callsOf('statusBar.update') as { id?: string; text?: string }[]).at(-1)
  for (let turn = 0; turn < 20 && last()?.text !== '2 open · 1 in progress'; turn++) await worker.request('todos.list')
  assert.equal(last()?.id, 'open-count')
  assert.equal(last()?.text, '2 open · 1 in progress')
})

const WORKSPACES = {
  workspaces: [
    { id: 'wt1', kind: 'worktree', name: 'feat', project: 'web', projectId: 'p1', path: '/src/web', branch: 'feat', hostId: 'local' },
    { id: 'folder:f1', kind: 'folder', name: 'Notes workspace', project: null, path: '/notes', branch: null, hostId: null }
  ],
  truncated: false
}

const statusEvent = (terminalId: string, state: 'working' | 'done', outcome?: 'success' | 'failure') => ({
  workspaceId: 'wt1',
  paneKey: 'pane-1',
  terminalId,
  state,
  receivedAt: 1,
  mainAgent: { state, stateStartedAt: 1, ...(outcome ? { outcome } : {}) }
})

test('starting an agent launches it with the to-do as its prompt, and its status moves the to-do', async () => {
  worker = await mountWorker(workerModule, {
    host: mockHost({ results: { 'workspace.list': WORKSPACES, 'agent.launch': { terminalId: 'term_1' } } })
  })
  const added = (await worker.request('todos.add', { text: 'Fix login acme/web#7' })) as Todo
  const started = (await worker.request('todos.start', { id: added.id, workspaceId: 'wt1', agent: 'claude' })) as Todo
  assert.deepEqual(worker.host.callsOf('agent.launch'), [
    { workspaceId: 'wt1', agent: 'claude', prompt: 'Fix login\n\nLinks:\n- https://github.com/acme/web/issues/7' }
  ])
  assert.equal(started.status, 'doing')
  assert.deepEqual(
    started.sessions.map(({ at: _, ...s }) => s),
    [{ workspaceId: 'wt1', workspace: 'web', branch: 'feat', agent: 'claude', terminalId: 'term_1', sessionId: null, state: 'working' }]
  )

  const writes = (): number => worker!.host.callsOf('storage.set').length
  const before = writes()
  assert.ok(before > 0, 'storage writes are host calls')
  await worker.emit('agent.status.changed', statusEvent('term_other', 'done', 'success'))
  assert.equal(writes(), before, 'an unrelated agent writes nothing')

  await worker.emit('agent.status.changed', statusEvent('term_1', 'done', 'success'))
  const [reviewed] = (await worker.request('todos.list')) as Todo[]
  assert.equal(reviewed.status, 'review')
  assert.equal(reviewed.sessions[0].state, 'done')
  assert.deepEqual(worker.refusals, [])
})

test('an agent already running claims a to-do; its workspace is found even under another id', async () => {
  const agents = {
    agents: [{ terminalId: 'term_9', title: null, agent: 'codex', state: 'blocked', stateStartedAt: 1, sessionId: 's9' }]
  }
  worker = await mountWorker(workerModule, { host: mockHost({ results: { 'workspace.list': WORKSPACES, 'agents.list': agents } }) })
  const a = (await worker.request('todos.add', { text: 'A' })) as Todo
  const claimed = (await worker.request('todos.claim', { id: a.id, workspace: 'wt1', terminal: 'term_9' })) as Todo
  assert.deepEqual(
    claimed.sessions.map(({ at: _, ...s }) => s),
    [{ workspaceId: 'wt1', workspace: 'web', branch: 'feat', agent: 'codex', terminalId: 'term_9', sessionId: 's9', state: 'blocked' }]
  )
  const b = (await worker.request('todos.add', { text: 'B' })) as Todo
  const viaEnv = (await worker.request('todos.claim', { id: b.id, workspace: 'folder:e8b6', terminal: 'term_9', agent: 'omp' })) as Todo
  assert.equal(viaEnv.sessions[0].workspaceId, 'wt1')
  assert.equal(viaEnv.sessions[0].agent, 'omp')
})

test('a past session links, lists, opens by resuming, and unlinks', async () => {
  const past = {
    sessions: [
      { sessionId: 's5', agent: 'claude', title: 'Login bug', workspaceId: 'wt1', hostId: 'local', branch: 'feat', createdAt: null, updatedAt: 5, messageCount: 3, totalTokens: 9, running: false }
    ],
    truncated: false
  }
  worker = await mountWorker(workerModule, {
    host: mockHost({
      results: {
        'workspace.list': WORKSPACES,
        'agent.listSessions': past,
        'agent.resume': { terminalId: 'term_2', started: true },
        'terminal.focus': (p: { terminalId: string }) => ({ focused: p.terminalId === 'term_2' }),
        'workspace.open': { opened: true }
      }
    })
  })
  assert.deepEqual(await worker.request('sessions.recent', { workspaceId: 'wt1' }), [
    { sessionId: 's5', agent: 'claude', title: 'Login bug', workspaceId: 'wt1', branch: 'feat', updatedAt: 5, running: false }
  ])
  assert.deepEqual(worker.host.callsOf('agent.listSessions'), [{ workspaceId: 'wt1', limit: 20 }])
  const a = (await worker.request('todos.add', { text: 'A' })) as Todo
  const linked = (await worker.request('todos.linkSession', { id: a.id, sessionId: 's5' })) as Todo
  assert.deepEqual(linked.sessions.map((s) => [s.workspace, s.sessionId, s.terminalId, s.state]), [['web', 's5', null, null]])
  assert.equal(linked.status, 'ready')

  assert.deepEqual(await worker.request('sessions.open', { id: a.id, key: 's5' }), { how: 'resumed' })
  assert.deepEqual(worker.host.callsOf('agent.resume'), [{ workspaceId: 'wt1', agent: 'claude', sessionId: 's5' }])
  const [resumed] = (await worker.request('todos.list')) as Todo[]
  assert.deepEqual(resumed.sessions.map((s) => [s.sessionId, s.terminalId]), [['s5', 'term_2']])
  assert.deepEqual(await worker.request('sessions.open', { id: a.id, key: 'term_2' }), { how: 'focused' })

  const unlinked = (await worker.request('todos.unlinkSession', { id: a.id, key: 'term_2' })) as Todo
  assert.deepEqual(unlinked.sessions, [])
  assert.deepEqual(worker.refusals, [])
})

test('a session with neither terminal nor session id opens its workspace', async () => {
  const stored = { id: 'a', title: 'A', status: 'ready', sessions: [{ workspaceId: 'wt1', workspace: 'web', at: 1 }] }
  worker = await mountWorker(workerModule, { host: mockHost({ storage: { todos: [stored] }, results: { 'workspace.open': { opened: true } } }) })
  assert.deepEqual(await worker.request('sessions.open', { id: 'a', key: 'wt1' }), { how: 'workspace' })
  assert.deepEqual(worker.host.callsOf('workspace.open'), [{ workspaceId: 'wt1' }])
})

test('session requests refuse bad input, and a denied permission says so', async () => {
  worker = await mountWorker(workerModule, { host: mockHost({ storage: { todos: [{ id: 'a', title: 'A' }] }, capabilities: ['storage:own'] }) })
  for (const [name, input] of [
    ['todos.start', { id: 'a', agent: 'claude' }],
    ['todos.start', { id: 'missing', workspaceId: 'wt1', agent: 'claude' }],
    ['todos.claim', { id: 'a', workspace: 'wt1' }],
    ['todos.linkSession', { id: 'a' }],
    ['todos.unlinkSession', { id: 'a', key: 'nope' }],
    ['sessions.open', { id: 'a', key: 'nope' }],
    ['sessions.recent', { workspaceId: 3 }]
  ] as const) {
    await assert.rejects(worker.request(name, input), (e: unknown) => e instanceof Error && 'code' in e && e.code === 'invalid_params')
  }
  await assert.rejects(
    worker.request('todos.start', { id: 'a', workspaceId: 'wt1', agent: 'claude' }),
    (e: unknown) => e instanceof Error && 'code' in e && e.code === 'capability_denied' && /Could not list workspaces.*Allow Private Todo/.test(e.message)
  )
})

test('workspaces are named by their project, else their own name, with the branch apart', async () => {
  const context = { workspaceId: 'folder:f1', branch: '', displayName: 'Notes workspace', terminals: [] }
  worker = await mountWorker(workerModule, {
    host: mockHost({ results: { 'workspace.list': WORKSPACES, 'workspace.readContext': context } })
  })
  assert.deepEqual(await worker.request('workspaces.list'), {
    workspaces: [
      { id: 'wt1', name: 'web', title: 'feat', branch: 'feat', project: 'web' },
      { id: 'folder:f1', name: 'Notes workspace', title: 'Notes workspace', branch: null, project: null }
    ],
    focused: 'folder:f1'
  })
})

test('notes: add, derive titles, update, list newest first, remove', async () => {
  worker = await mountWorker(workerModule, { host: mockHost() })
  const first = (await worker.request('notes.add', { body: '# Plan\n- [ ] one' })) as Note
  const file = (await worker.request('notes.add', { body: 'text', title: 'Readme', source: 'README.md' })) as Note
  assert.equal(first.title, 'Plan')
  assert.equal(file.source, 'README.md')
  const updated = (await worker.request('notes.update', { id: first.id, body: '# Plan B' })) as Note
  assert.equal(updated.title, 'Plan B')
  assert.deepEqual(((await worker.request('notes.list')) as Note[]).map((n) => n.title), ['Readme', 'Plan B'])
  assert.deepEqual(await worker.request('notes.remove', { id: file.id }), { removed: 1 })
  assert.deepEqual(((await worker.request('notes.list')) as Note[]).map((n) => n.id), [first.id])
  for (const [name, input] of [
    ['notes.add', {}],
    ['notes.add', { body: 1 }],
    ['notes.add', { body: 'x', source: 2 }],
    ['notes.update', { id: 'missing', body: 'x' }],
    ['notes.update', { id: first.id, body: null }],
    ['notes.remove', { id: 'missing' }]
  ] as const) {
    await assert.rejects(worker.request(name, input), (e: unknown) => e instanceof Error && 'code' in e && e.code === 'invalid_params')
  }
})

test('the Guide opens once, on a fresh install only; an upgrade just sets the flag', async () => {
  const fresh = mockHost()
  worker = await mountWorker(workerModule, { host: fresh })
  const asked = await Promise.all([worker.request('guide.firstRun'), worker.request('guide.firstRun')])
  assert.deepEqual(asked, [{ show: true }, { show: false }], 'two panels: only the first shows it')
  assert.equal(fresh.data().storage[workerModule.GUIDE_SEEN_KEY], true)
  await worker.request('todos.add', { text: 'First' })
  assert.deepEqual(await worker.request('guide.firstRun'), { show: false })
  await worker.deactivate()

  for (const [name, input] of [
    ['todos.add', { text: 'Kept' }],
    ['notes.add', { body: 'Kept' }]
  ] as const) {
    const upgraded = mockHost()
    worker = await mountWorker(workerModule, { host: upgraded })
    await worker.request(name, input)
    assert.deepEqual(await worker.request('guide.firstRun'), { show: false }, `with ${name}`)
    assert.equal(upgraded.data().storage[workerModule.GUIDE_SEEN_KEY], true)
    await worker.deactivate()
  }
  worker = undefined
})
