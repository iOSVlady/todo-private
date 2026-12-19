import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import type { JsonValue } from 'orca'
import { afterEach, assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import type { Todo } from './model'
import type { Offer } from './offers'
import type { ProjectInfo } from './projects'
import * as workerModule from './worker'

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
const offers = async (): Promise<Offer[]> => ((await worker!.request('folders.offers')) as { offers: Offer[] }).offers
const connectOffers = async (input?: { repos: string[] }): Promise<ProjectInfo[]> =>
  ((await worker!.request('folders.connectOffers', input)) as { connected: ProjectInfo[] }).connected
/** Past the write debounce, for asserting that nothing was written. */
const pastDebounce = (): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, 600))

const FIX_LOGIN = '---\ntitle: Fix login\nassignee: sam\n---\nSafari only.\n'

/** `repo` with `.kanso/config.json` holding `config` (none when null) and the folders in `dirs`. */
async function makeRepo(repo: string, config: string | null, dirs: string[]): Promise<void> {
  await mkdir(`${dir}/${repo}`, { recursive: true })
  if (config !== null) {
    await mkdir(`${dir}/${repo}/.kanso`, { recursive: true })
    await writeFile(`${dir}/${repo}/.kanso/config.json`, config)
  }
  for (const d of dirs) await mkdir(`${dir}/${repo}/${d}`, { recursive: true })
}

test('offers repos by their config or the default folder and connects them, creating projects, without rewriting files', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  await makeRepo('web', '{ "todos": "agent/todos" }', ['agent/todos', 'plans'])
  await writeFile(`${dir}/web/agent/todos/fix-login.md`, FIX_LOGIN)
  await makeRepo('api', null, ['plans'])
  await makeRepo('ops', '{ "todos": "tasks" }', ['plans'])
  await makeRepo('docs', '{ "todos": ', ['plans'])
  worker = await mountWorker(workerModule, { host: mockHost({ results: { 'workspace.list': listing('web', 'api', 'ops', 'docs') } }) })

  // ops names a folder it lacks; docs' config does not parse, so the default does not apply to it either.
  assert.deepEqual(await offers(), [{ repo: 'web', folder: 'agent/todos', project: 'web', source: 'config' }])
  assert.deepEqual(await worker.request('folders.setDefault', { folder: './plans/' }), { folder: 'plans' })
  assert.deepEqual(await worker.request('folders.default'), { folder: 'plans' })
  await worker.request('projects.add', { name: 'Web' })
  assert.deepEqual(await offers(), [
    { repo: 'api', folder: 'plans', project: 'api', source: 'default' },
    { repo: 'web', folder: 'agent/todos', project: 'Web', source: 'config' }
  ])

  const [api] = await connectOffers({ repos: ['API'] })
  assert.deepEqual([api.name, api.repo, api.folder], ['api', 'api', 'plans'])
  const [web] = await connectOffers()
  assert.deepEqual([web.name, web.repo, web.folder], ['Web', 'web', 'agent/todos'])
  assert.deepEqual(((await worker.request('projects.list')) as ProjectInfo[]).map((p) => [p.name, p.repo, p.folder]), [
    ['api', 'api', 'plans'],
    ['Web', 'web', 'agent/todos']
  ])
  assert.deepEqual(((await worker.request('todos.list')) as Todo[]).map((t) => [t.title, t.project]), [['Fix login', 'Web']])
  assert.deepEqual(await offers(), [])

  await pastDebounce()
  assert.equal(await readFile(`${dir}/web/agent/todos/fix-login.md`, 'utf8'), FIX_LOGIN)
  assert.deepEqual(await readdir(`${dir}/web/agent/todos`), ['fix-login.md'])
  assert.deepEqual(await readdir(`${dir}/api/plans`), [])
  assert.deepEqual(worker.refusals, [])
})

test('a dismissed offer and the default folder persist; the linked project is offered; bad input is refused', async () => {
  dir = await mkdtemp(`${tmpdir()}/kanso-test-`)
  await makeRepo('web', '{ "todos": "agent/todos" }', ['agent/todos'])
  await makeRepo('api', null, ['agent/todos'])
  const results = { 'workspace.list': listing('web', 'api') }
  worker = await mountWorker(workerModule, { host: mockHost({ results }) })
  await worker.request('projects.add', { name: 'Site', repo: 'web' })
  await worker.request('folders.setDefault', { folder: 'agent/todos' })
  assert.deepEqual(
    (await offers()).map((o) => [o.repo, o.project, o.source]),
    [
      ['api', 'api', 'default'],
      ['web', 'Site', 'config']
    ]
  )

  assert.deepEqual(await worker.request('folders.dismissOffer', { repo: 'web' }), { dismissed: ['web'] })
  assert.deepEqual(await worker.request('folders.dismissOffer', { repo: 'WEB' }), { dismissed: ['web'] })
  const storage = worker.host.data().storage as Record<string, JsonValue>
  assert.deepEqual([storage['folders.dismissed'], storage['folders.default']], [['web'], 'agent/todos'])

  await worker.deactivate()
  worker = await mountWorker(workerModule, { host: mockHost({ results, storage }) })
  assert.deepEqual(await worker.request('folders.default'), { folder: 'agent/todos' })
  assert.deepEqual((await offers()).map((o) => o.repo), ['api'])
  await assert.rejects(worker.request('folders.connectOffers', { repos: ['web'] }), invalid)
  await assert.rejects(worker.request('folders.connectOffers', { repos: 'api' }), invalid)
  await assert.rejects(worker.request('folders.dismissOffer', {}), invalid)
  await assert.rejects(worker.request('folders.setDefault', { folder: '../shared' }), invalid)
  await assert.rejects(worker.request('folders.setDefault', {}), invalid)

  assert.deepEqual(await worker.request('folders.setDefault', { folder: ' ' }), { folder: null })
  assert.deepEqual(await worker.request('folders.default'), { folder: null })
  assert.deepEqual(await offers(), [])
})
