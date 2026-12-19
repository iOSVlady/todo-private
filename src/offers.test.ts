import { assert, test } from 'orca/testing'
import { decideOffers, declaredFolder, offerProject, parseConfig, parseDefaultFolder, parseDismissed, type RepoFolder } from './offers'
import type { Project } from './projects'

const project = (name: string, repo: string | null = null, folder: string | null = null): Project => ({ name, color: 'blue', repo, folder, createdAt: 0 })
const repo = (name: string, folder: string, source: RepoFolder['source'] = 'config', exists = true): RepoFolder => ({ repo: name, folder, source, exists })

test('config: a folder by cleanFolder rules, none when unnamed, and a reason for bad JSON or a bad folder', () => {
  assert.deepEqual(parseConfig('{ "todos": "./agent\\\\todos/" }'), { todos: 'agent/todos' })
  assert.deepEqual(parseConfig('{ "other": 1 }'), { todos: null })
  assert.ok('error' in parseConfig('{ todos: agent/todos }'))
  assert.ok('error' in parseConfig('["agent/todos"]'))
  assert.ok('error' in parseConfig('{ "todos": 3 }'))
  const outside = parseConfig('{ "todos": "../shared" }')
  assert.ok('error' in outside && outside.error.includes('folder must stay inside the repo'))
  assert.ok('error' in parseConfig('{ "todos": "/abs/todos" }'))
})

test('config: the prefix and the project an offer creates; a bad one is a reason', () => {
  assert.deepEqual(parseConfig('{ "prefix": "TASK", "project": " Acme  Web " }'), { todos: null, prefix: 'TASK', project: 'Acme Web' })
  assert.deepEqual(parseConfig('{ "todos": "plans", "prefix": "TD" }'), { todos: 'plans', prefix: 'TD' })
  for (const text of ['{ "prefix": "T" }', '{ "prefix": "task" }', '{ "prefix": 3 }', '{ "prefix": "TASK-1" }', '{ "prefix": "TOOLONG" }']) {
    assert.ok('error' in parseConfig(text), text)
  }
  for (const text of ['{ "project": "  " }', '{ "project": 3 }']) assert.ok('error' in parseConfig(text), text)
})

test('declared folder: the config wins, the default fills in for a repo without one, a broken config declares nothing', () => {
  assert.deepEqual(declaredFolder('{ "todos": "plans" }', 'agent/todos'), { folder: 'plans', source: 'config' })
  assert.deepEqual(declaredFolder(null, 'agent/todos'), { folder: 'agent/todos', source: 'default' })
  assert.deepEqual(declaredFolder('{}', 'agent/todos'), { folder: 'agent/todos', source: 'default' })
  assert.equal(declaredFolder('{ "todos": "../x" }', 'agent/todos'), null)
  assert.equal(declaredFolder('not json', 'agent/todos'), null)
  assert.equal(declaredFolder(null, null), null)
})

test('stored default folder and dismissed repos read back clean', () => {
  assert.deepEqual([parseDefaultFolder('./plans/'), parseDefaultFolder('../x'), parseDefaultFolder(null), parseDefaultFolder(3)], ['plans', null, null, null])
  assert.deepEqual(parseDismissed([' web ', '', 3, 'api']), ['web', 'api'])
  assert.deepEqual(parseDismissed('web'), [])
})

test('offers repos whose folder exists, unless a project is connected to the repo or the offer was dismissed', () => {
  const projects = [project('Ops', 'ops', 'tasks'), project('Site', 'docs')]
  const offers = decideOffers(
    [repo('web', 'agent/todos'), repo('api', 'plans', 'default'), repo('OPS', 'agent/todos'), repo('mobile', 'agent/todos'), repo('gone', 'todos', 'config', false), repo('docs', 'todos')],
    projects,
    ['MOBILE']
  )
  assert.deepEqual(offers, [
    { repo: 'api', folder: 'plans', project: 'api', source: 'default' },
    { repo: 'docs', folder: 'todos', project: 'Site', source: 'config' },
    { repo: 'web', folder: 'agent/todos', project: 'web', source: 'config' }
  ])
})

test('an offer names the linked project, else an unlinked one named like the repo, else a new one after the repo', () => {
  assert.equal(offerProject([project('Site', 'WEB')], 'web'), 'Site')
  assert.equal(offerProject([project('Web')], 'web'), 'Web')
  assert.equal(offerProject([], 'acme-web'), 'acme-web')
  assert.equal(offerProject([project('web', 'other')], 'web'), 'web 2')
  assert.equal(offerProject([project('web', 'other'), project('web 2')], 'web'), 'web 3')
  assert.equal(offerProject([], 'web', 'Site'), 'Site', 'the config names the project')
  assert.equal(offerProject([project('Site')], 'web', 'Site'), 'Site', 'an unlinked project of that name is connected')
  assert.equal(offerProject([project('Site', 'other')], 'web', 'Site'), 'Site 2', 'a name linked elsewhere is numbered')
  const offers = decideOffers([{ ...repo('web', 'todos'), project: 'Site' }], [project('Site', 'other')], [])
  assert.equal(offers[0].project, 'Site 2')
})
