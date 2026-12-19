import { assert, test } from 'orca/testing'
import type { Todo } from './model'
import {
  checkProjectName,
  cleanFolder,
  folderOwner,
  isConnected,
  defaultProjectColor,
  parseProjects,
  projectInfos,
  projectRepos,
  randomProjectColor,
  removeProject,
  renameTodos,
  syncProjects,
  type Project
} from './projects'

const todo = (over: Partial<Todo>): Todo => ({
  id: 'x',
  ref: '',
  title: 'x',
  status: 'ready',
  priority: null,
  tags: [],
  description: '',
  notes: '',
  links: [],
  sessions: [],
  assignee: null,
  comments: [],
  review: null,
  progress: null,
  project: null,
  order: 0,
  createdAt: 0,
  updatedAt: 0,
  doneAt: null,
  parentId: null,
  ...over
})
const project = (name: string, over: Partial<Project> = {}): Project => ({ name, color: 'blue', repo: null, folder: null, createdAt: 0, ...over })

test('stored projects are cleaned: names trimmed and unique, bad colours fall back, empty repos are none', () => {
  assert.deepEqual(
    parseProjects([
      { name: '  Web  app ', color: 'teal', repo: 'acme/web', createdAt: 3 },
      { name: 'web app', color: 'red' },
      { name: 'API', color: '#fff', repo: '  ' },
      { name: '' },
      'junk'
    ]),
    [
      { name: 'Web app', color: 'teal', repo: 'acme/web', folder: null, createdAt: 3 },
      { name: 'API', color: defaultProjectColor('API'), repo: null, folder: null, createdAt: 0 }
    ]
  )
  assert.deepEqual(parseProjects(null), [])
})

test('names: cleaned, at most 60 characters, never two alike in any case', () => {
  const web = project('Web')
  assert.deepEqual(checkProjectName([web], '  New   one '), { name: 'New one' })
  assert.equal(checkProjectName([web], 'WEB'), 'a project named Web already exists')
  assert.deepEqual(checkProjectName([web], 'WEB', web), { name: 'WEB' })
  assert.match(checkProjectName([], 'x'.repeat(61)) as string, /at most 60/)
  assert.match(checkProjectName([], ' ') as string, /must be a project name/)
  assert.ok(Array.from({ length: 50 }, (_, i) => randomProjectColor(() => i / 50)).every((c) => c !== 'gray'))
})

test('sync: a record for every project the to-dos name, oldest to-do first, spelled as the record', () => {
  const synced = syncProjects(
    [todo({ id: 'a', project: 'nova', createdAt: 7 }), todo({ id: 'b', project: 'Nova', createdAt: 3 }), todo({ id: 'c', project: 'web' })],
    [project('Web', { color: 'green' })]
  )
  assert.ok(synced.added && synced.respelled)
  assert.deepEqual(synced.projects, [project('Web', { color: 'green' }), { name: 'nova', color: defaultProjectColor('nova'), repo: null, folder: null, createdAt: 3 }])
  assert.deepEqual(synced.todos.map((t) => t.project), ['nova', 'nova', 'Web'])
  const again = syncProjects(synced.todos, synced.projects)
  assert.ok(!again.added && !again.respelled)
})

test('counts, repos, rename and delete', () => {
  const list = [todo({ id: 'a', project: 'Web' }), todo({ id: 'b', project: 'web', status: 'done' }), todo({ id: 'c', ref: 'API-1', project: 'API' })]
  const projects = [project('Web', { repo: 'acme/web' }), project('API'), project('Docs')]
  assert.deepEqual(projectInfos(projects, list).map((p) => [p.name, p.open, p.total]), [['API', 1, 1], ['Docs', 0, 0], ['Web', 1, 2]])
  assert.deepEqual([...projectRepos(projects)], [['web', 'acme/web']])
  assert.deepEqual(renameTodos(list, 'WEB', 'Site').map((t) => t.project), ['Site', 'Site', 'API'])
  const removed = removeProject(list, projects, projects[1])
  assert.deepEqual([removed.moved, removed.deleted], [1, 0])
  assert.deepEqual(removed.todos.map((t) => [t.project, t.ref]), [['Web', ''], ['web', ''], [null, 'API-1']])
  assert.deepEqual(removed.projects.map((p) => p.name), ['Web', 'Docs'])

  // Connected: its to-dos leave Kanso; a sub-issue outside keeps existing without a parent.
  const web = project('Web', { repo: 'acme/web', folder: 'agent/todos' })
  const withChild = [...list, todo({ id: 'd', project: 'WEB', parentId: 'a' })]
  const gone = removeProject(withChild, [web], web)
  assert.deepEqual([gone.moved, gone.deleted], [0, 3])
  assert.deepEqual(gone.todos.map((t) => [t.id, t.project, t.parentId]), [['c', 'API', null]])
  assert.deepEqual(gone.projects, [])
})

test('connected folders: cleaned or refused with a reason, read only with a repo, one project per folder', () => {
  assert.equal(cleanFolder('./agent/todos/'), 'agent/todos')
  assert.equal(cleanFolder(' docs\\todos '), 'docs/todos')
  assert.equal(cleanFolder('a//b'), 'a/b')
  for (const bad of ['', '   ', '../x', 'a/../b', '/abs', '~/x', 'C:/x', '.git/hooks', 'a\u0000b', 7, null]) {
    assert.equal(typeof cleanFolder(bad), 'object', JSON.stringify(bad))
  }
  const [web, api] = parseProjects([
    { name: 'Web', color: 'teal', repo: 'acme/web', folder: './agent/todos/' },
    { name: 'API', color: 'teal', repo: null, folder: 'agent/todos' }
  ])
  assert.equal(web.folder, 'agent/todos')
  assert.equal(api.folder, null, 'a folder needs a repo')
  assert.ok(isConnected(web) && !isConnected(api))
  assert.equal(parseProjects([{ name: 'Bad', color: 'teal', repo: 'acme/web', folder: '../up' }])[0].folder, null)
  const docs = project('Docs', { repo: 'ACME/web', folder: 'Agent/Todos' })
  assert.equal(folderOwner([web, docs], 'acme/web', 'agent/todos', docs), web)
  assert.equal(folderOwner([web, docs], 'acme/web', 'agent/todos', web), docs, 'case-insensitive')
  assert.equal(folderOwner([web], 'acme/web', 'other'), undefined)
})
