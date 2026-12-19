import type { JsonValue } from 'orca'
import { afterEach, assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import type { Todo } from './model'
import { parseHub, setRunner, snapshots, type Runner } from './sync'
import * as workerModule from './worker'

let hub: TestWorker | undefined
let client: TestWorker | undefined
let up = true
afterEach(async () => {
  await client?.deactivate()
  await hub?.deactivate()
  hub = client = undefined
  up = true
  setRunner(null)
})

const row = (id: string, name: string, project: string, branch: string | null) => ({ id, kind: 'worktree' as const, name, project, path: `/${id}`, branch, hostId: 'local' })
const hostWith = (rows: ReturnType<typeof row>[], storage: Record<string, JsonValue> = {}) =>
  mockHost({ storage, results: { 'workspace.list': { workspaces: rows, truncated: false }, 'agent.launch': { terminalId: `term-${rows[0].id}` } } })

/** The CLI, answered by the hub's worker. */
const viaHub: Runner = async (args) => {
  if (!up) throw new Error('offline')
  const at = args.indexOf('--data')
  const input = at < 0 ? null : (JSON.parse(args[at + 1]) as JsonValue)
  try {
    return JSON.stringify({ ok: true, result: { result: await hub!.request(args[4], input) } })
  } catch (error) {
    const e = error as Error & { code?: string }
    if (!e.code) console.log('HUB ERROR', args[4], e.stack)
    return JSON.stringify({ ok: false, error: { code: 'plugin_request_failed', message: `local.todo-private answered ${args[4]} with ${e.code}: ${e.message}`, data: { requestCode: e.code } } })
  }
}
const titles = async (w: TestWorker): Promise<string[]> => ((await w.request('todos.list')) as Todo[]).map((t) => t.title).sort()
async function until(check: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (await check()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  assert.fail('did not settle')
}

async function pair(): Promise<void> {
  setRunner(viaHub)
  hub = await mountWorker(workerModule, { host: hostWith([row('h1', 'main', 'Numo', 'main')]) })
  client = await mountWorker(workerModule, { host: hostWith([row('c1', 'Машина', 'Andrii', null)]) })
}

test('joining moves the list to the hub, and edits go both ways', async () => {
  await pair()
  await hub!.request('todos.add', { text: 'From hub' })
  await client!.request('todos.add', { text: 'From client +numo' })
  await client!.request('sync.connect', { environment: 'linux', label: 'Linux' })
  assert.deepEqual(await titles(hub!), ['From client', 'From hub'])
  await until(async () => (await titles(client!)).length === 2)
  // A request answers with the copy already up to date.
  await client!.request('todos.add', { text: 'Third' })
  assert.deepEqual(await titles(client!), ['From client', 'From hub', 'Third'])
  assert.deepEqual(await titles(hub!), ['From client', 'From hub', 'Third'])
  await hub!.request('todos.add', { text: 'Fourth' })
  await until(async () => (await titles(client!)).includes('Fourth'))
  const refs = ((await hub!.request('todos.list')) as Todo[]).map((t) => t.ref)
  assert.equal(new Set(refs).size, 4)
})

test('workspaces of both computers are listed, and an agent starts on the one picked', async () => {
  await pair()
  await client!.request('sync.connect', { environment: 'linux', label: 'Linux' })
  const { workspaces } = (await client!.request('workspaces.list')) as { workspaces: { id: string; host: string; title: string }[] }
  assert.deepEqual(workspaces.map((w) => [w.id, w.title]), [['h1', 'main'], ['c1', 'Машина']])
  assert.equal(workspaces[0].host, 'Linux')
  const todo = (await client!.request('todos.add', { text: 'Work' })) as Todo
  await client!.request('todos.start', { id: todo.id, workspaceId: 'h1', agent: 'claude' })
  assert.equal(hub!.host.callsOf('agent.launch').length, 1)
  assert.equal(client!.host.callsOf('agent.launch').length, 0)
  await client!.request('todos.start', { id: todo.id, workspaceId: 'c1', agent: 'claude' })
  assert.equal(client!.host.callsOf('agent.launch').length, 1)
  const sessions = ((await hub!.request('todos.list')) as Todo[])[0].sessions.map((s) => s.workspaceId).sort()
  assert.deepEqual(sessions, ['c1', 'h1'])
})

test('with the hub away the copy still reads, an edit says why it failed, and it catches up', async () => {
  await pair()
  await hub!.request('todos.add', { text: 'Kept' })
  await client!.request('sync.connect', { environment: 'linux', label: 'Linux' })
  await until(async () => (await titles(client!)).length === 1)
  up = false
  await assert.rejects(client!.request('todos.add', { text: 'Lost' }), /Linux is not reachable/)
  assert.deepEqual(await titles(client!), ['Kept'])
  up = true
  await client!.request('todos.add', { text: 'Back' })
  assert.deepEqual(await titles(client!), ['Back', 'Kept'])
  await assert.rejects(client!.request('todos.remove', { id: 'nope' }), (e: unknown) => e instanceof Error && !/answered/.test(e.message))
})

test('a failed join changes nothing', async () => {
  await pair()
  await client!.request('todos.add', { text: 'Mine' })
  up = false
  await assert.rejects(client!.request('sync.connect', { environment: 'linux' }))
  await client!.request('todos.add', { text: 'Still mine' })
  assert.deepEqual(await titles(client!), ['Mine', 'Still mine'])
})

test('a snapshot request is held until something changes; a hub name is never an option', async () => {
  const data = new Map<string, JsonValue>()
  const storage = { get: async (k: string) => data.get(k) ?? null, set: async (k: string, v: JsonValue) => void data.set(k, v), delete: async (k: string) => void data.delete(k), keys: async () => [...data.keys()] }
  const s = snapshots(storage, 5000)
  const first = await s.next(null)
  let answered = false
  const held = s.next({ boot: first.boot, rev: first.rev }).then((v) => ((answered = true), v))
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(answered, false)
  s.changed('ui')
  s.changed('todos')
  assert.equal((await held).rev, first.rev + 1)
  assert.equal(parseHub({ environment: '--help' }), null)
})
