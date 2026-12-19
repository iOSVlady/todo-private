import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { afterEach, assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import type { Todo } from './model'
import { defaultProjectColor, type ProjectInfo } from './projects'
import * as workerModule from './worker'

let worker: TestWorker | undefined
let dir: string | undefined
afterEach(async () => {
  await worker?.deactivate()
  if (dir) await rm(dir, { recursive: true, force: true })
  dir = undefined
})

const invalid = (e: unknown): boolean => e instanceof Error && 'code' in e && e.code === 'invalid_params'
const list = async (): Promise<ProjectInfo[]> => (await worker!.request('projects.list')) as ProjectInfo[]
const todos = async (): Promise<Todo[]> => (await worker!.request('todos.list')) as Todo[]

test('migration: every project the to-dos name becomes a record with the colour it showed', async () => {
  const stored = [
    { id: 'a', title: 'One', project: 'web', status: 'ready', createdAt: 5 },
    { id: 'b', title: 'Two', project: 'Web', status: 'done', createdAt: 2 },
    { id: 'c', title: 'Three', project: 'api', status: 'ready', createdAt: 9 },
    { id: 'd', title: 'Loose', project: null, status: 'ready', createdAt: 1 }
  ]
  worker = await mountWorker(workerModule, { host: mockHost({ storage: { todos: stored } }) })
  assert.deepEqual(await list(), [
    { name: 'api', color: defaultProjectColor('api'), repo: null, folder: null, createdAt: 9, open: 1, total: 1, sync: null },
    { name: 'web', color: defaultProjectColor('web'), repo: null, folder: null, createdAt: 2, open: 1, total: 2, sync: null }
  ])
  // Each to-do is spelled as its record.
  assert.deepEqual((await todos()).map((t) => t.project).sort(), ['api', 'web', 'web', null].sort())
  assert.deepEqual(worker.refusals, [])
})

test('a project can exist with no to-dos: listed, focusable, and quick add takes its spelling', async () => {
  worker = await mountWorker(workerModule, { host: mockHost() })
  const docs = (await worker.request('projects.add', { name: '  Docs ', color: 'teal' })) as ProjectInfo
  assert.deepEqual({ ...docs, createdAt: 0 }, { name: 'Docs', color: 'teal', repo: null, folder: null, createdAt: 0, open: 0, total: 0, sync: null })
  const scopes = (await worker.request('todos.projects')) as { projects: { name: string; open: number }[] }
  assert.deepEqual(scopes.projects, [{ name: 'Docs', open: 0 }])
  const added = (await worker.request('todos.add', { text: 'Write the guide +docs' })) as Todo
  assert.equal(added.project, 'Docs')
  const fresh = (await worker.request('todos.add', { text: 'Ship +Site' })) as Todo
  assert.equal(fresh.project, 'Site')
  assert.deepEqual((await list()).map((p) => [p.name, p.open]), [['Docs', 1], ['Site', 1]])
  assert.equal((await list())[1].color, defaultProjectColor('Site'))
})

test('rename moves the to-dos, keeps their refs, and new to-dos keep the prefix', async () => {
  worker = await mountWorker(workerModule, { host: mockHost() })
  const a = (await worker.request('todos.add', { text: 'First +web' })) as Todo
  await worker.request('todos.add', { text: 'Other +api' })
  assert.equal(a.ref, 'WEB-1')
  const renamed = (await worker.request('projects.update', { name: 'WEB', rename: 'Website', color: 'purple' })) as ProjectInfo
  assert.deepEqual([renamed.name, renamed.color, renamed.open], ['Website', 'purple', 1])
  const moved = (await todos()).find((t) => t.id === a.id)!
  assert.deepEqual([moved.project, moved.ref], ['Website', 'WEB-1'])
  const next = (await worker.request('todos.add', { text: 'Second +website' })) as Todo
  assert.deepEqual([next.project, next.ref], ['Website', 'WEB-2'])
  assert.deepEqual((await list()).map((p) => p.name), ['api', 'Website'])
  // A case-only rename is not a collision with itself.
  await worker.request('projects.update', { name: 'website', rename: 'WEBSITE' })
  assert.deepEqual((await todos()).filter((t) => t.project === 'WEBSITE').map((t) => t.ref).sort(), ['WEB-1', 'WEB-2'])
  assert.deepEqual(worker.refusals, [])
})

test('delete moves its to-dos to No project with their refs; none is deleted, the prefix is not reused', async () => {
  worker = await mountWorker(workerModule, { host: mockHost() })
  await worker.request('todos.add', { text: 'One +web' })
  await worker.request('todos.add', { text: 'Two +web' })
  assert.deepEqual(await worker.request('projects.remove', { name: 'Web' }), { removed: 1, moved: 2 })
  const after = await todos()
  assert.deepEqual(after.map((t) => [t.project, t.ref]).sort(), [[null, 'WEB-1'], [null, 'WEB-2']])
  assert.deepEqual(await list(), [])
  const loose = (await worker.request('todos.add', { text: 'Three' })) as Todo
  assert.equal(loose.ref, 'K-1')
  const again = (await worker.request('todos.add', { text: 'Four +web' })) as Todo
  assert.notEqual(again.ref.split('-')[0], 'WEB')
  assert.deepEqual((await todos()).filter((t) => t.project === null).map((t) => t.ref).sort(), ['K-1', 'WEB-1', 'WEB-2'])
})

test('collisions and bad input are refused and change nothing', async () => {
  worker = await mountWorker(workerModule, { host: mockHost() })
  await worker.request('projects.add', { name: 'Web', repo: 'acme/web' })
  await worker.request('projects.add', { name: 'API' })
  for (const [name, input] of [
    ['projects.add', { name: 'web' }],
    ['projects.add', { name: '  ' }],
    ['projects.add', { name: 'x'.repeat(61) }],
    ['projects.add', { name: 'Docs', color: '#fff' }],
    ['projects.add', { name: 'Docs', repo: 'ACME/WEB' }],
    ['projects.update', { name: 'API', rename: 'web' }],
    ['projects.update', { name: 'API', repo: 'acme/web' }],
    ['projects.update', { name: 'API', repo: 7 }],
    ['projects.update', { name: 'API', rename: 3 }],
    ['projects.update', { name: 'Gone', color: 'red' }],
    ['projects.update', {}],
    ['projects.remove', { name: 'Gone' }]
  ] as const) {
    await assert.rejects(worker.request(name, input), invalid)
  }
  assert.deepEqual((await list()).map((p) => [p.name, p.repo]), [['API', null], ['Web', 'acme/web']])
  // Unlinking frees the repo.
  await worker.request('projects.update', { name: 'Web', repo: null })
  await worker.request('projects.update', { name: 'API', repo: 'acme/web' })
  assert.deepEqual((await list()).map((p) => [p.name, p.repo]), [['API', 'acme/web'], ['Web', null]])
})

test('a new repo reconnects the same folder there, leaving the old files; a repo focus includes its to-dos; repo null disconnects', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  const workspace = (id: string, project: string) => ({ id, kind: 'worktree', name: 'main', project, projectId: id, path: `${dir}/${project}`, branch: 'main', hostId: 'local' })
  worker = await mountWorker(workerModule, {
    host: mockHost({ results: { 'workspace.list': { workspaces: [workspace('w1', 'web'), workspace('w2', 'site')], truncated: false } } })
  })
  const a = (await worker.request('todos.add', { text: 'Fix +web' })) as Todo
  await worker.request('projects.connect', { name: 'web' })
  assert.equal(((await worker.request('todos.get', { id: a.id })) as { file?: string }).file, `${dir}/web/.kanso/todos/WEB-1.md`)
  const moved = (await worker.request('projects.update', { name: 'web', repo: 'site' })) as ProjectInfo
  assert.deepEqual([moved.repo, moved.folder, moved.sync?.state], ['site', '.kanso/todos', 'ok'])
  assert.equal(((await worker.request('todos.get', { id: a.id })) as { file?: string }).file, `${dir}/site/.kanso/todos/WEB-1.md`)
  assert.deepEqual(await readdir(`${dir}/site/.kanso/todos`), ['WEB-1.md'])
  // Past the write debounce (mountWorker has no fake clock): the old repo's file stays.
  await new Promise((resolve) => setTimeout(resolve, 600))
  assert.deepEqual(await readdir(`${dir}/web/.kanso/todos`), ['WEB-1.md'])
  const inRepo = (await worker.request('todos.list', { repo: 'site' })) as Todo[]
  assert.deepEqual(inRepo.map((t) => t.id), [a.id])
  const scopes = (await worker.request('todos.projects')) as { repos: { name: string; open: number }[] }
  assert.deepEqual(scopes.repos, [{ name: 'site', open: 1 }])

  const unlinked = (await worker.request('projects.update', { name: 'web', repo: null })) as ProjectInfo
  assert.deepEqual([unlinked.repo, unlinked.folder, unlinked.sync], [null, null, null])
  assert.deepEqual(await readdir(`${dir}/site/.kanso/todos`), ['WEB-1.md'])
  assert.deepEqual(worker.refusals, [])
})

test('renaming a project links the repo named like it; a connected one keeps its file records', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  worker = await mountWorker(workerModule, {
    host: mockHost({
      results: {
        'workspace.list': {
          workspaces: [{ id: 'w1', kind: 'worktree', name: 'main', project: 'web', projectId: 'p1', path: dir, branch: 'main', hostId: 'local' }],
          truncated: false
        }
      }
    })
  })
  const a = (await worker.request('todos.add', { text: 'Fix +web' })) as Todo
  const renamed = (await worker.request('projects.update', { name: 'web', rename: 'Website' })) as ProjectInfo
  assert.equal(renamed.repo, 'web')
  assert.equal('file' in ((await worker.request('todos.get', { id: a.id })) as object), false, 'not connected yet')
  await worker.request('projects.connect', { name: 'Website' })
  await worker.request('projects.update', { name: 'Website', rename: 'Site' })
  assert.equal(((await worker.request('todos.get', { id: a.id })) as { file?: string }).file, `${dir}/.kanso/todos/WEB-1.md`)
  // A file deleted outside still removes its to-do after the rename.
  await rm(`${dir}/.kanso/todos/WEB-1.md`)
  assert.deepEqual(await worker.request('todos.refresh', { project: 'site' }), { added: 0, updated: 0, removed: 1, errors: [] })
  assert.deepEqual(await todos(), [])
})
