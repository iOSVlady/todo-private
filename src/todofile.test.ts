import { assert, test } from 'orca/testing'
import { listPath } from './listfile'
import type { Todo } from './model'
import type { Project } from './projects'
import {
  applyMine,
  dropSynced,
  fileHash,
  ignoreList,
  isSkippedFile,
  migrateToFolders,
  markList,
  mergeFiles,
  parseConflicts,
  parseFolderStatuses,
  parseSynced,
  parseTodoFile,
  pathOf,
  pickFolder,
  pickList,
  planWrites,
  renameSynced,
  resolveFolders,
  serializeTodo,
  shouldWrite,
  todoPath,
  writeRefusal,
  type FileTodo,
  type Folders
} from './todofile'

const T0 = Date.parse('2026-12-01T10:00:00.000Z')

const todo = (over: Partial<Todo>): Todo => ({
  id: 'a1',
  ref: 'WEB-1',
  title: 'Fix login',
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
  project: 'web',
  order: 0,
  createdAt: T0,
  updatedAt: T0,
  doneAt: null,
  parentId: null,
  ...over
})

const fileFields = (t: Todo): FileTodo => {
  const { sessions: _s, project: _p, order: _o, parentId: _pa, assignee: _a, comments: _c, review: _r, progress: _pg, ...rest } = t
  return rest
}

test('a to-do file reads like markdown with frontmatter', () => {
  const text = serializeTodo(
    todo({
      title: 'Fix: the "login" bug',
      status: 'done',
      priority: 'high',
      tags: ['auth', 'web'],
      links: ['https://github.com/acme/web/issues/7'],
      description: 'Steps:\n- [x] Safari',
      notes: 'Asked Sam',
      doneAt: T0 + 1000
    })
  )
  assert.equal(
    text,
    [
      '---',
      'id: a1',
      'ref: WEB-1',
      'title: "Fix: the \\"login\\" bug"',
      'status: done',
      'priority: high',
      'labels: [auth, web]',
      'links:',
      '  - https://github.com/acme/web/issues/7',
      'created: 2026-12-01T10:00:00.000Z',
      'updated: 2026-12-01T10:00:00.000Z',
      'completed: 2026-12-01T10:00:01.000Z',
      '---',
      '',
      'Steps:\n- [x] Safari',
      '',
      '## Notes',
      '',
      'Asked Sam',
      ''
    ].join('\n')
  )
})

test('files round-trip: tricky titles, multi-line markdown, empty fields', () => {
  const cases: Partial<Todo>[] = [
    {},
    { title: 'a: b # c' },
    { title: "it's \"quoted\" and 'single'" },
    { title: '  spaces  around'.trim() + ' #1' },
    { title: 'null' },
    { title: '42' },
    { title: '- starts with a dash' },
    { title: '[bracketed], {braced}' },
    { title: 'emoji 🚀 and ünïcode' },
    { title: 'back\\slash and tab\there' },
    { tags: ['a,b', 'null', '12', 'x-y'] },
    { links: ['https://example.com/a?b=c#d', 'https://github.com/acme/web/pull/3'] },
    {
      description: '# Heading\n\n```ts\nconst a = 1\n---\n```\n\n    indented\n- [ ] item',
      notes: 'line 1\n\nline 3'
    },
    { description: 'Has its own\n\n## Notes\n\nin the description', notes: 'real notes' },
    { description: '', notes: 'only notes' },
    { description: 'only description', notes: '' },
    { status: 'done', doneAt: T0 + 5, priority: 'low' },
    { status: 'backlog', priority: 'med', createdAt: 0 }
  ]
  for (const over of cases) {
    const t = fileFields(todo(over))
    const parsed = parseTodoFile(serializeTodo(t))
    assert.deepEqual(parsed, t, JSON.stringify(over))
    assert.equal(fileHash(parsed as FileTodo), fileHash(t))
  }
})

test('hand-written files are read leniently; broken ones say why', () => {
  const parsed = parseTodoFile(
    "---\r\ntitle: 'Write it''s docs'\r\nstatus: review\r\npriority: Medium\r\nlabels:\r\n- '#Docs'\r\n- docs\r\nlinks: [acme/web#3, not a link]\r\nextra: ignored\r\n---\r\nBody text\r\n"
  )
  assert.deepEqual(parsed, {
    id: '',
    ref: '',
    title: "Write it's docs",
    status: 'review',
    priority: 'med',
    tags: ['docs'],
    links: ['https://github.com/acme/web/issues/3'],
    description: 'Body text',
    notes: '',
    createdAt: 0,
    updatedAt: 0,
    doneAt: null,
    extra: 'extra: ignored'
  })
  assert.equal(parseTodoFile('just text'), 'missing frontmatter: the file must start with a --- line')
  assert.equal(parseTodoFile('---\ntitle: x\n'), 'missing the --- line that closes the frontmatter')
  assert.equal(parseTodoFile('---\nstatus: ready\n---\n'), 'title is missing')
  assert.match(parseTodoFile('---\ntitle: x\nstatus: someday-maybe\n---\n') as string, /status must be.*status and state also accept open/)
  const st = (v: string) => (parseTodoFile(`---\ntitle: x\nstatus: ${v}\n---\n`) as { status: string }).status
  assert.deepEqual(['open', 'closed', 'in-progress', 'Review'].map(st), ['ready', 'done', 'doing', 'review'])
  assert.match(parseTodoFile('---\ntitle: x\nstate: maybe\n---\n') as string, /state must be/)
  assert.match(parseTodoFile('---\ntitle: x\npriority: urgent\n---\n') as string, /priority must be/)
  assert.match(parseTodoFile('---\ntitle: x\ncreated: yesterday\n---\n') as string, /created is not a date/)
  assert.equal(parseTodoFile('---\ntitle: "unclosed\n---\n'), 'a quoted value is not valid')
})

test('the folder is the main checkout, else main or master, else the first', () => {
  assert.equal(pickFolder([]), null)
  assert.equal(pickFolder([{ path: '/a', branch: 'feat', primary: false }, { path: '/b', branch: 'x', primary: true }]), '/b')
  assert.equal(pickFolder([{ path: '/a', branch: 'feat', primary: false }, { path: '/b', branch: 'main', primary: false }]), '/b')
  assert.equal(pickFolder([{ path: '/a', branch: 'feat', primary: false }]), '/a')
})

const project = (name: string, over: Partial<Project> = {}): Project => ({ name, color: 'blue', repo: null, folder: null, createdAt: 0, ...over })
const checkout = (project: string, path: string, primary = true) => ({ project, path, branch: 'main', primary })

test('only connected projects get a folder: in the repo’s main checkout', () => {
  const map = resolveFolders(
    [
      project('Website', { repo: 'Web', folder: 'agent/todos' }),
      project('web'),
      project('API', { repo: 'api' }),
      project('Docs', { repo: 'docs', folder: 'todos' })
    ],
    [checkout('web', '/wt/web-feature', false), checkout('web', '/src/web/'), checkout('api', '/src/api'), checkout('tools', '/src/tools')]
  )
  assert.deepEqual([...map], [['website', { name: 'Website', root: '/src/web/', dir: '/src/web/agent/todos' }]])
})

const folders: Folders = new Map([
  ['web', { name: 'web', root: '/repo/web', dir: '/repo/web/todos' }],
  ['api', { name: 'api', root: '/repo/api', dir: '/repo/api/todos' }]
])

test('writes only changed files, keeps recorded names, deletes removed and moved ones, keeps unconnected ones', () => {
  const a = todo({ id: 'a', ref: 'WEB-1' })
  const b = todo({ id: 'b', ref: 'API-1', project: 'api' })
  const c = todo({ id: 'c', ref: 'K-1', project: null })
  const d = todo({ id: 'd', ref: 'OLD-1', project: 'old' })
  const e = todo({ id: 'e', ref: 'WEB-3' })
  const f = todo({ id: 'f', ref: 'WEB-4' })
  assert.equal(todoPath('/repo/web/todos/', 'WEB-1'), '/repo/web/todos/WEB-1.md')
  const synced = {
    '/repo/web/todos/idea.md': { id: 'a', hash: fileHash(a), project: 'web' },
    '/repo/web/todos/WEB-9.md': { id: 'gone', hash: 'x', project: 'web' },
    '/repo/web/todos/WEB-2.md': { id: 'b', hash: 'x', project: 'web' },
    '/repo/old/todos/OLD-1.md': { id: 'd', hash: 'x', project: 'old' },
    '/repo/old/todos/OLD-2.md': { id: 'gone2', hash: 'x', project: 'old' }
  }
  assert.equal(pathOf(synced, 'a', '/repo/web/todos/'), '/repo/web/todos/idea.md')
  assert.equal(pathOf(synced, 'a', '/repo/api/todos'), undefined)
  const taken = new Set(['/repo/web/todos/WEB-3.md', '/repo/web/todos/idea.md'])
  const plan = planWrites([a, b, c, d, e, f], folders, synced, taken)
  assert.deepEqual(plan.write.map((w) => w.path), ['/repo/api/todos/API-1.md', '/repo/web/todos/WEB-3-2.md', '/repo/web/todos/WEB-4.md'])
  assert.deepEqual(plan.write[0].record, { id: 'b', hash: fileHash(b), project: 'api' })
  assert.deepEqual(plan.remove.sort(), ['/repo/web/todos/WEB-2.md', '/repo/web/todos/WEB-9.md'])
  const edited = planWrites([{ ...a, title: 'Fix logout', ref: 'WEB-7' }], folders, synced, taken)
  assert.deepEqual(edited.write.map((w) => w.path), ['/repo/web/todos/idea.md'])
  assert.deepEqual(planWrites([{ ...a, updatedAt: T0 + 9, sessions: [] }], folders, synced, taken).write, [])
  const two = planWrites([e, { ...f, ref: 'WEB-3' }], folders, {}, new Set())
  assert.deepEqual(two.write.map((w) => w.path), ['/repo/web/todos/WEB-3.md', '/repo/web/todos/WEB-3-2.md'])
})

test('a new file never takes a name that differs from a present or recorded one only in case', () => {
  const e = todo({ id: 'e', ref: 'WEB-3' })
  const f = todo({ id: 'f', ref: 'WEB-4' })
  const synced = { '/repo/web/todos/web-4.md': { id: 'other', hash: 'x', project: 'web' } }
  const plan = planWrites([e, f], folders, synced, new Set(['/repo/web/todos/web-3.md']))
  assert.deepEqual(plan.write.map((w) => w.path), ['/repo/web/todos/WEB-3-2.md', '/repo/web/todos/WEB-4-2.md'])
})

test('a file is not overwritten when it holds another to-do, changed outside, or is gone', () => {
  const a = todo({ id: 'a', updatedAt: T0 + 10 })
  const rec = { id: 'a', hash: fileHash(todo({ id: 'a' })), project: 'web' }
  assert.ok(shouldWrite(null, a, undefined))
  assert.ok(shouldWrite(serializeTodo(todo({ id: 'a' })), a, rec))
  assert.ok(!shouldWrite(serializeTodo(todo({ id: 'other' })), a, rec))
  assert.ok(!shouldWrite(serializeTodo(todo({ id: 'a', title: 'Pulled', updatedAt: T0 + 20 })), a, rec))
  assert.ok(!shouldWrite(serializeTodo(todo({ id: 'a', title: 'Older', updatedAt: T0 + 5 })), a, rec), 'changed outside, whatever its updated says')
  assert.ok(!shouldWrite(null, a, rec), 'a synced file that is gone is not recreated')
  assert.ok(!shouldWrite('---\ntitle: half\nstatus: soon\n---\n', a, rec), 'a file that does not parse is never overwritten')
  assert.ok(!shouldWrite('---\ntitle: unclosed\n', a, undefined))
})

test('a forced read takes a file changed outside whatever its updated says', () => {
  const dir = '/repo/web/todos'
  const path = `${dir}/WEB-1.md`
  const mine = todo({ id: 'a', ref: 'WEB-1', title: 'Mine', updatedAt: T0 + 50 })
  const read = todo({ id: 'a', ref: 'WEB-1', title: 'Original' })
  const file = { path, project: 'web', text: serializeTodo(todo({ id: 'a', ref: 'WEB-1', title: 'Outside', description: 'From the file.', updatedAt: T0 + 10 })) }
  const synced = { [path]: { id: 'a', hash: fileHash(read), project: 'web' } }
  assert.equal(mergeFiles([mine], [file], [], synced, T0 + 100, () => 'new').todos[0].title, 'Mine', 'newer updated wins')
  const forced = mergeFiles([mine], [file], [], synced, T0 + 100, () => 'new', new Set(), new Set(), new Set(), new Set([path]))
  assert.deepEqual([forced.todos[0].title, forced.todos[0].description], ['Outside', 'From the file.'])
})

test('a file without dates keeps the to-do’s creation and completion dates, and no empty Notes heading is written', () => {
  const dir = '/repo/web/todos'
  const path = `${dir}/WEB-1.md`
  const mine = todo({ id: 'a', ref: 'WEB-1', createdAt: T0, status: 'done', doneAt: T0 + 5, updatedAt: T0 + 50 })
  const read = todo({ id: 'a', ref: 'WEB-1', title: 'Original' })
  const text = '---\nid: a\nref: WEB-1\ntitle: Fix login\nstatus: done\n---\n\nBody\n'
  const synced = { [path]: { id: 'a', hash: fileHash(read), project: 'web' } }
  const merged = mergeFiles([mine], [{ path, project: 'web', text }], [], synced, T0 + 50, () => 'new', new Set(), new Set(), new Set(), new Set([path]))
  const [mergedTodo] = merged.todos
  assert.equal(mergedTodo.createdAt, T0, 'the file has no created date: Kanso’s stays')
  assert.equal(mergedTodo.doneAt, T0 + 5, 'the file has no completed date: Kanso’s stays')
  const written = serializeTodo(fileFields(mergedTodo))
  assert.equal(written.includes('1970'), false, 'never the epoch')
  assert.equal(written.includes('## Notes'), false, 'no heading for empty notes')
})

test('refresh: new files add, changed files update, deleted files remove; both changed, newest wins', () => {
  const dir = '/repo/web/todos'
  const a = todo({ id: 'a', ref: 'WEB-1', title: 'A', updatedAt: T0 })
  const b = todo({ id: 'b', ref: 'WEB-2', title: 'B', updatedAt: T0 })
  const c = todo({ id: 'c', ref: 'WEB-3', title: 'C', updatedAt: T0 })
  const keep = todo({ id: 'k', ref: 'WEB-4', title: 'Local newer', updatedAt: T0 + 50 })
  const synced = parseSynced({
    [`${dir}/WEB-1.md`]: { id: 'a', hash: fileHash(a), project: 'web' },
    [`${dir}/WEB-2.md`]: { id: 'b', hash: fileHash(b), project: 'web' },
    [`${dir}/WEB-3.md`]: { id: 'c', hash: fileHash(c), project: 'web' },
    [`${dir}/WEB-4.md`]: { id: 'k', hash: fileHash({ ...keep, title: 'Synced' }), project: 'web' },
    '/elsewhere/.kanso/todos/X-1.md': { id: 'x', hash: 'h', project: 'x' },
    bad: 'dropped'
  })
  const files = [
    // Hand edit without touching `updated`: the file wins.
    { path: `${dir}/WEB-1.md`, project: 'Web', text: serializeTodo({ ...a, title: 'A edited', status: 'done', doneAt: T0 }) },
    { path: `${dir}/WEB-2.md`, project: 'Web', text: serializeTodo(b) },
    { path: `${dir}/WEB-4.md`, project: 'Web', text: serializeTodo({ ...keep, title: 'File older', updatedAt: T0 + 10 }) },
    { path: `${dir}/new.md`, project: 'Web', text: '---\ntitle: From an agent\n---\nDo it' },
    { path: `${dir}/broken.md`, project: 'Web', text: '---\ntitle: x\nstatus: soon\n---\n' }
  ]
  const merged = mergeFiles([a, b, c, keep], files, [dir], synced, T0 + 100, () => 'n1')
  assert.deepEqual(
    merged.todos.map((t) => [t.id, t.title, t.status, t.updatedAt - T0]),
    [
      ['a', 'A edited', 'done', 100],
      ['b', 'B', 'ready', 0],
      ['k', 'Local newer', 'ready', 50],
      ['n1', 'From an agent', 'ready', 100]
    ]
  )
  assert.equal(merged.todos[3].description, 'Do it')
  assert.equal(merged.todos[3].project, 'web')
  assert.deepEqual(merged.summary, { added: 1, updated: 1, removed: 1, errors: [{ file: `${dir}/broken.md`, error: parseTodoFile('---\ntitle: x\nstatus: soon\n---\n') as string }] })
  assert.deepEqual(Object.keys(merged.synced).sort(), [
    '/elsewhere/.kanso/todos/X-1.md',
    `${dir}/WEB-1.md`,
    `${dir}/WEB-2.md`,
    `${dir}/WEB-4.md`,
    `${dir}/new.md`
  ])
  // The local change still wins: its file is rewritten on the next write.
  assert.equal(planWrites(merged.todos, folders, merged.synced, new Set()).write.some((w) => w.todo.id === 'k'), true)
})

test('a file renamed by hand moves its to-do instead of removing it', () => {
  const dir = '/repo/web/todos'
  const a = todo({ id: 'a' })
  const synced = { [`${dir}/WEB-1.md`]: { id: 'a', hash: fileHash(a), project: 'web' } }
  const merged = mergeFiles([a], [{ path: `${dir}/renamed.md`, project: 'web', text: serializeTodo(a) }], [dir], synced, T0, () => 'n')
  assert.deepEqual(merged.summary, { added: 0, updated: 0, removed: 0, errors: [] })
  assert.deepEqual(merged.todos, [a])
})

test('sub-issues: parent round-trips, Refresh resolves it, an unknown address is reported', () => {
  const dir = '/repo/web/todos'
  const parent = todo({ id: 'p', ref: 'WEB-1', title: 'Parent' })
  const child = todo({ id: 'c', ref: 'WEB-2', title: 'Child', parentId: 'p' })
  const plan = planWrites([parent, child], folders, {}, new Set())
  const text = plan.write.find((w) => w.todo.id === 'c')!.text
  assert.match(text, /^ref: WEB-2\nparent: WEB-1$/m)
  assert.ok(!plan.write.find((w) => w.todo.id === 'p')!.text.includes('parent:'), 'only when set')
  assert.equal((parseTodoFile(text) as FileTodo).parent, 'WEB-1')
  assert.equal(fileHash(parent), fileHash({ ...parent, parent: null }), 'files without a parent hash as before')

  const synced = Object.fromEntries(plan.write.map((w) => [w.path, w.record]))
  const same = mergeFiles([parent, child], plan.write.map((w) => ({ path: w.path, project: 'web', text: w.text })), [dir], synced, T0, () => 'n')
  assert.deepEqual(same.summary, { added: 0, updated: 0, removed: 0, errors: [] })

  const files = [
    { path: `${dir}/a.md`, project: 'web', text: '---\ntitle: Under one\nparent: web-1\n---\n' },
    { path: `${dir}/b.md`, project: 'web', text: '---\ntitle: Lost\nparent: WEB-99\n---\n' }
  ]
  let n = 0
  const merged = mergeFiles([parent], files, [dir], {}, T0, () => `n${++n}`)
  assert.deepEqual(merged.todos.map((t) => [t.title, t.parentId]), [['Parent', null], ['Under one', 'p'], ['Lost', null]])
  assert.deepEqual(merged.summary.errors.map((e) => e.file), [`${dir}/b.md`])
  assert.match(merged.summary.errors[0].error, /WEB-99/)
})

test('files Kanso did not write keep their bytes until their to-do changes in Kanso', () => {
  const dir = '/repo/web/todos'
  const plainPath = `${dir}/launch-checklist.md`
  const frontPath = `${dir}/ship-docs.md`
  const own = todo({ id: 'own', ref: 'WEB-1', title: 'Release notes' })
  const files = [
    { path: `${dir}/WEB-1.md`, project: 'web', text: serializeTodo(own) },
    { path: plainPath, project: 'web', text: '# Launch checklist\n\nBook the venue first.\n' },
    { path: frontPath, project: 'web', text: '---\ntitle: Ship docs\nowner: sam\n---\nWrite the guide.\n' }
  ]
  let n = 0
  const read = mergeFiles([own], files, [dir], { [`${dir}/WEB-1.md`]: { id: 'own', hash: fileHash(own), project: 'web' } }, T0, () => `n${++n}`)
  assert.deepEqual(read.summary, { added: 2, updated: 0, removed: 0, errors: [] })
  assert.deepEqual([pathOf(read.synced, 'n1', dir), pathOf(read.synced, 'n2', dir)], [plainPath, frontPath])
  // As `save` gives them: an address each.
  const saved = read.todos.map((t, i) => (t.ref ? t : { ...t, ref: `WEB-${i + 1}` }))
  const ship = saved.find((t) => t.id === 'n2')!
  assert.deepEqual(planWrites(saved, folders, read.synced, new Set()).write, [], 'reading and giving an address write nothing')

  const again = mergeFiles(saved, files, [dir], read.synced, T0 + 5, () => 'x')
  assert.deepEqual(again.summary, { added: 0, updated: 0, removed: 0, errors: [] })
  assert.deepEqual(again.synced, read.synced, 'Refresh keeps the records')
  const other = saved.map((t) => (t.id === 'own' ? { ...t, title: 'Release notes v2', updatedAt: T0 + 9 } : t))
  assert.deepEqual(planWrites(other, folders, read.synced, new Set()).write.map((w) => w.todo.id), ['own'], 'another to-do changing writes only its file')

  const edited = saved.map((t) => (t.id === 'n2' ? { ...t, status: 'doing' as const, updatedAt: T0 + 9 } : t))
  const plan = planWrites(edited, folders, read.synced, new Set())
  assert.deepEqual(plan.write.map((w) => w.path), [frontPath])
  assert.ok(shouldWrite(files[2].text, plan.write[0].todo, read.synced[frontPath]))
  assert.match(plan.write[0].text, new RegExp(`^---\\nid: n2\\nref: ${ship.ref}\\ntitle: Ship docs\\nstatus: doing\\n`))
  assert.match(plan.write[0].text, /\nowner: sam\n---\n\nWrite the guide\.\n$/)
  assert.equal(plan.write[0].record.kept, undefined, 'once written in Kanso’s format it syncs like any other')

  // An outside edit to a kept file wins while Kanso has not changed its to-do.
  const changed = files.map((f) => (f.path === plainPath ? { ...f, text: '# Launch checklist\n\nBook the venue and the caterer.\n' } : f))
  const pulled = mergeFiles(saved, changed, [dir], read.synced, T0 + 20, () => 'x')
  assert.deepEqual(pulled.summary, { added: 0, updated: 1, removed: 0, errors: [] })
  assert.equal(pulled.todos.find((t) => t.id === 'n1')!.description, 'Book the venue and the caterer.')
  assert.deepEqual(planWrites(pulled.todos, folders, pulled.synced, new Set()).write, [])
  assert.deepEqual(parseSynced(read.synced), read.synced)
})

test('folder statuses read back: known states only, problems kept with their level, keys lower-case', () => {
  const read = parseFolderStatuses({
    Web: {
      state: 'ok',
      files: 3,
      problems: [
        { file: 'a.md', error: 'title is missing' },
        { file: 1 },
        { file: 'todo-list.md', error: 'write `- [ ] `', level: 'error', line: 12, ref: 'WEB-3' },
        { file: 'todo-list.md', error: 'priority is !high, !med or !low', level: 'warning', line: 0, ref: '' },
        { file: 'b.md', error: 'odd', level: 'loud', line: '4' }
      ],
      at: 5
    },
    api: { state: 'weird' },
    docs: 'junk'
  })
  assert.deepEqual(read, {
    web: {
      state: 'ok',
      files: 3,
      problems: [
        { file: 'a.md', error: 'title is missing', level: 'error' },
        { file: 'todo-list.md', error: 'write `- [ ] `', level: 'error', line: 12, ref: 'WEB-3' },
        { file: 'todo-list.md', error: 'priority is !high, !med or !low', level: 'warning' },
        { file: 'b.md', error: 'odd', level: 'error' }
      ],
      at: 5
    }
  })
  assert.deepEqual(parseFolderStatuses([]), {})
})

test('lenient reading: a title from the heading or the file name, and aliases other tools write', () => {
  const headed = parseTodoFile('Intro line\n# Fix the login\n\nSteps here\n\n## Notes\n\nn', 'whatever.md') as FileTodo
  assert.equal(headed.title, 'Fix the login')
  assert.equal(headed.description, 'Intro line\n\nSteps here')
  assert.equal(headed.notes, 'n')
  assert.equal((parseTodoFile('Just a body', 'fix-login.md') as FileTodo).title, 'Fix login')
  assert.equal((parseTodoFile('Just a body', 'fix-login.md') as FileTodo).description, 'Just a body')
  assert.equal((parseTodoFile('---\nstatus: ready\n---\nBody', 'add_dark mode.md') as FileTodo).title, 'Add dark mode')
  assert.equal(parseTodoFile('no title anywhere'), 'missing frontmatter: the file must start with a --- line')
  const states: [string, string][] = [
    ['open', 'ready'], ['todo', 'ready'], ['in-progress', 'doing'], ['wip', 'doing'], ['started', 'doing'],
    ['blocked', 'backlog'], ['waiting', 'backlog'], ['later', 'backlog'], ['someday', 'backlog'],
    ['closed', 'done'], ['done', 'done'], ['fixed', 'done'], ['Review', 'review']
  ]
  for (const [state, status] of states) assert.equal((parseTodoFile(`---\ntitle: x\nstate: ${state}\n---\n`) as FileTodo).status, status, state)
  const aliased = parseTodoFile(
    '---\ntitle: x\nstate: closed\ntags: [ui]\nurl: https://example.com/a\nhtml_url: acme/web#4\ncreated_at: 2026-12-01T10:00:00Z\nclosed_at: 2026-12-02T10:00:00Z\n---\n'
  ) as FileTodo
  assert.deepEqual(aliased.tags, ['ui'])
  assert.deepEqual(aliased.links, ['https://example.com/a', 'https://github.com/acme/web/issues/4'])
  assert.equal(aliased.createdAt, T0)
  assert.equal(aliased.doneAt, Date.parse('2026-12-02T10:00:00Z'))
  assert.equal(aliased.extra, undefined, 'aliases read are not kept as unknown')
  assert.equal((parseTodoFile('---\ntitle: x\ndate: 2026-12-01T10:00:00Z\ndone_at: 2026-12-03\nstatus: done\n---\n') as FileTodo).createdAt, T0)
  assert.equal((parseTodoFile('---\ntitle: x\ndone_at: 2026-12-03\nstatus: done\n---\n') as FileTodo).doneAt, Date.parse('2026-12-03'))
  assert.deepEqual((parseTodoFile('---\ntitle: x\nlabels: a, B, c\n---\n') as FileTodo).tags, ['a', 'b', 'c'])
  assert.deepEqual((parseTodoFile('---\ntitle: x\ntags:\n  - one\n  - two\n---\n') as FileTodo).tags, ['one', 'two'])
})

test('unknown keys survive parse, serialize, parse and a Kanso edit; the hash ignores them', () => {
  const text = '---\ntitle: Ship it\nassignee: sam\nmilestone:\n  name: v2\n  due: 2026-12-20\nwatchers:\n- ann\n- bo\nstatus: doing\n---\nBody\n'
  const parsed = parseTodoFile(text, 'ship.md') as FileTodo
  const extra = 'assignee: sam\nmilestone:\n  name: v2\n  due: 2026-12-20\nwatchers:\n- ann\n- bo'
  assert.equal(parsed.extra, extra)
  const again = parseTodoFile(serializeTodo(parsed)) as FileTodo
  assert.deepEqual(again, parsed)
  assert.equal(fileHash(parsed), fileHash({ ...parsed, extra: undefined }))
  const dir = '/repo/web/todos'
  const path = `${dir}/ship.md`
  const merged = mergeFiles([], [{ path, project: 'web', text }], [dir], {}, T0, () => 'n1')
  assert.equal(merged.synced[path].extra, extra)
  assert.equal(merged.todos[0].ref, '')
  const edited = { ...merged.todos[0], ref: 'WEB-5', title: 'Ship it now' }
  const plan = planWrites([edited], folders, merged.synced, new Set([path]))
  assert.deepEqual(plan.write.map((w) => w.path), [path])
  assert.equal(plan.write[0].record.extra, extra)
  const written = parseTodoFile(plan.write[0].text) as FileTodo
  assert.equal(written.extra, extra)
  assert.equal(written.title, 'Ship it now')
  assert.deepEqual(parseSynced({ [path]: plan.write[0].record }), { [path]: plan.write[0].record })
})

test('README and similar files are not to-dos', () => {
  for (const name of ['README.md', 'readme.md', 'INDEX.md', 'CHANGELOG.md', 'License.md', 'CONTRIBUTING.md', 'AGENTS.md', 'CLAUDE.md', '_draft.md', '.hidden.md']) {
    assert.ok(isSkippedFile(name), name)
  }
  assert.ok(!isSkippedFile('readme-fix.md'))
  const dir = '/repo/web/todos'
  const merged = mergeFiles([], [{ path: `${dir}/README.md`, project: 'web', text: '# About this folder' }], [dir], {}, T0, () => 'n')
  assert.deepEqual(merged.todos, [])
  assert.deepEqual(merged.summary, { added: 0, updated: 0, removed: 0, errors: [] })
})

test('a renamed project keeps its records, so deleting a to-do still deletes its file; dropping keeps files', () => {
  const a = todo({ id: 'a', project: 'Site' })
  const synced = { '/repo/web/todos/idea.md': { id: 'a', hash: fileHash(a), project: 'web' }, '/x/K-1.md': { id: 'k', hash: 'h', project: 'other' } }
  const renamed = renameSynced(synced, 'Web', 'Site')
  assert.equal(renamed['/repo/web/todos/idea.md'].project, 'site')
  const site: Folders = new Map([['site', { name: 'Site', root: '/repo/web', dir: '/repo/web/todos' }]])
  assert.deepEqual(planWrites([a], site, renamed, new Set()).write, [], 'the file stays where it is')
  assert.deepEqual(planWrites([], site, renamed, new Set()).remove, ['/repo/web/todos/idea.md'])
  assert.deepEqual(planWrites([], site, synced, new Set()).remove, [], 'without the rename the file would be orphaned')
  assert.deepEqual(Object.keys(dropSynced(renamed, 'SITE')), ['/x/K-1.md'])
})

test('migration: projects the old storage mode synced connect to .kanso/todos with their repo pinned', () => {
  const projects = [
    project('Website', { repo: 'Web' }),
    project('web'),
    project('api'),
    project('Docs'),
    project('Old'),
    project('Pinned', { repo: 'tools', folder: 'notes' })
  ]
  const synced = { '/gone/old/.kanso/todos/OLD-1.md': { id: 'o', hash: 'h', project: 'old' } }
  const out = migrateToFolders(projects, synced, [checkout('web', '/src/web'), checkout('API', '/src/api'), checkout('tools', '/src/tools')])
  assert.deepEqual(
    out.map((p) => [p.name, p.repo, p.folder]),
    [
      ['Website', 'Web', '.kanso/todos'],
      ['web', null, null],
      ['api', 'API', '.kanso/todos'],
      ['Docs', null, null],
      ['Old', 'Old', '.kanso/todos'],
      ['Pinned', 'tools', 'notes']
    ]
  )
})

const msg = (n: number): string => `holds ${n} tasks; add "kanso: list" to its front matter to read it as a list, or split it into files`

test('files holding several tasks ask to become a list or be split', () => {
  const todoMd = '# Tasks\n\n## Doing\n- [ ] Migrate DB #infra\n  - [x] Dump staging\n  - [ ] Test restore\n\n## Later\n- [ ] Dark mode\n\n## Done\n- [x] Ship v1\n'
  assert.equal(parseTodoFile(todoMd, 'TODO.md'), msg(3))
  const work = '# Work\n\nSome notes.\n\n- [ ] Write report ⏫\n- [x] Pay invoice\n- [ ] Water plants\n'
  assert.equal(parseTodoFile(work, 'work.md'), msg(3))
  const plan = '# Plan: search\n\n## Phase 1\n- [x] Pick tokenizer\n- [x] Build indexer\n\n## Phase 2\n- [ ] Parser\n- [ ] Ranking\n\n## Log\n2024-05-02: BM25.\n'
  assert.equal(parseTodoFile(plan, 'PLAN.md'), msg(4))
  assert.equal(parseTodoFile(plan, 'search.md'), msg(4), 'two sections')
  assert.equal(parseTodoFile('- [ ] a\n* [x] b\n', 'notes.md'), msg(2), 'no heading')
})

test('a titled checklist stays one to-do', () => {
  const steps = parseTodoFile('# Fix login\n\n- [ ] Reproduce\n- [ ] Patch\n- [ ] Test\n', 'fix-login.md')
  assert.equal(typeof steps, 'object')
  assert.equal((steps as FileTodo).title, 'Fix login')
  const fronted = parseTodoFile('---\ntitle: Fix login\n---\n\n- [ ] a\n- [ ] b\n- [ ] c\n', 'todo.md')
  assert.equal(typeof fronted, 'object')
})

test('ignoreList matches names, case, comments and prefixes', () => {
  const ignored = ignoreList('# split already\nTODO.md\n\n  plan.md  \ndraft-*\n')
  assert.ok(ignored('todo.md'))
  assert.ok(ignored('PLAN.md'))
  assert.ok(ignored('Draft-one.md'))
  assert.ok(!ignored('# split already'))
  assert.ok(!ignored('work.md'))
  assert.ok(!ignored('todo.md.bak'))
  assert.ok(!ignoreList(null)('todo.md'))
})

test('a file holding tasks is reported with their count, and the count survives storage', () => {
  const dir = '/repo/web/todos'
  const text = '# Tasks\n\n## Doing\n- [ ] Migrate DB\n\n## Later\n- [ ] Dark mode\n- [x] Ship v1\n'
  const merged = mergeFiles([], [{ path: `${dir}/TODO.md`, project: 'web', text }], [dir], {}, T0, () => 'n')
  assert.deepEqual(merged.summary.errors, [{ file: `${dir}/TODO.md`, error: msg(3), tasks: 3 }])
  const broken = mergeFiles([], [{ path: `${dir}/b.md`, project: 'web', text: '---\ntitle: x\nstatus: whenever\n---\n' }], [dir], {}, T0, () => 'n')
  assert.equal('tasks' in broken.summary.errors[0], false, 'only files holding tasks carry a count')
  const stored = parseFolderStatuses({
    web: { state: 'ok', files: 0, at: 1, problems: [{ file: 'TODO.md', error: msg(3), tasks: 3 }, { file: 'b.md', error: 'bad', tasks: 'many' }] }
  })
  assert.deepEqual(stored.web.problems, [{ file: 'TODO.md', error: msg(3), level: 'error', tasks: 3 }, { file: 'b.md', error: 'bad', level: 'error' }])
})

test('list files: opting in keeps the rest of the file, and new to-dos go to todo-list.md, else the first by name', () => {
  assert.equal(markList('# Tasks\n- [ ] a\n'), '---\nkanso: list\n---\n\n# Tasks\n- [ ] a\n')
  assert.equal(markList('---\nowner: sam\n---\n- [ ] a\n'), '---\nkanso: list\nowner: sam\n---\n- [ ] a\n')
  assert.equal(markList('---\r\nowner: sam\r\n---\r\n'), '---\r\nkanso: list\r\nowner: sam\r\n---\r\n')
  assert.equal(markList('---\nno closing line\n'), '---\nkanso: list\n---\n\n---\nno closing line\n')
  assert.equal(pickList(['plan.md']), 'plan.md')
  assert.equal(pickList(['b.md', 'TODO-LIST.md', 'a.md']), 'TODO-LIST.md')
  assert.equal(pickList(['b.md', 'a.md']), 'a.md')
  assert.equal(pickList([]), null)

  const file = '/repo/web/todos/plan.md'
  const a = todo({ id: 'a', ref: 'WEB-1' })
  const b = todo({ id: 'b', ref: 'WEB-2' })
  const synced = { '/repo/web/todos/WEB-1.md': { id: 'a', hash: 'old', project: 'web' } }
  const plan = planWrites([a, b], folders, synced, new Set(), new Map([['/repo/web/todos', file]]))
  assert.deepEqual(plan.write.map((w) => [w.path, w.text === '']), [['/repo/web/todos/WEB-1.md', false], [listPath(file, 'WEB-2'), true]])
})

test('list items: the list wins where it changed, notes and dates included, and an item without a record finds its to-do by address', () => {
  const dir = '/repo/web/todos'
  const file = `${dir}/todo-list.md`
  const item = (title: string): string => `---\nref: WEB-1\ntitle: ${title}\nstatus: ready\n---\n`
  const local = todo({ id: 'a1', notes: 'from Kanso', createdAt: T0, updatedAt: T0 + 5 })
  const at = { path: listPath(file, 'WEB-1'), project: 'web' }
  const first = mergeFiles([local], [{ ...at, text: item('Fix login on Safari') }], [dir], {}, T0 + 10, () => 'new')
  assert.deepEqual(first.summary, { added: 0, updated: 1, removed: 0, errors: [] })
  assert.deepEqual(
    first.todos.map((t) => [t.id, t.title, t.notes, t.createdAt, t.updatedAt]),
    [['a1', 'Fix login on Safari', 'from Kanso', T0, T0 + 10]]
  )
  const again = mergeFiles(first.todos, [{ ...at, text: item('Fix login on Safari') }], [dir], first.synced, T0 + 20, () => 'new')
  assert.equal(again.summary.updated, 0)
  // Connecting rewrites nothing: Kanso's notes go into the list with its next edit there. A notes-only change is a change; the completion time within its day is not.
  assert.deepEqual(planWrites(again.todos, folders, again.synced, new Set()).write, [])
  const withNotes = mergeFiles(again.todos, [{ ...at, text: `${item('Fix login on Safari')}\n## Notes\n\nfrom Kanso\n` }], [dir], again.synced, T0 + 25, () => 'new')
  assert.equal(withNotes.summary.updated, 0)
  assert.deepEqual(planWrites(withNotes.todos, folders, withNotes.synced, new Set()).write, [])
  assert.deepEqual(planWrites([{ ...withNotes.todos[0], notes: 'more', updatedAt: T0 + 30 }], folders, withNotes.synced, new Set()).write.map((w) => w.path), [at.path])
  const done = { ...withNotes.todos[0], status: 'done' as const, doneAt: Date.parse('2026-12-01T15:30:00.000Z') }
  const doneText = `---\nref: WEB-1\ntitle: Fix login on Safari\nstatus: done\ncompleted: 2026-12-01\n---\n\n## Notes\n\nfrom Kanso\n`
  const doneRead = mergeFiles([done], [{ ...at, text: doneText }], [dir], withNotes.synced, T0 + 35, () => 'new')
  assert.equal(doneRead.todos[0].doneAt, done.doneAt, 'the same day keeps the exact time')
  assert.deepEqual(planWrites(doneRead.todos, folders, doneRead.synced, new Set()).write, [])
  const redated = mergeFiles(doneRead.todos, [{ ...at, text: doneText.replace('2026-12-01', '2026-11-30') }], [dir], doneRead.synced, T0 + 40, () => 'new')
  assert.equal(redated.todos[0].doneAt, Date.parse('2026-11-30'))
  assert.equal(redated.todos[0].notes, 'from Kanso')
  const edited = planWrites([{ ...again.todos[0], title: 'Kanso title' }], folders, again.synced, new Set()).write
  assert.deepEqual(edited.map((w) => [w.path, w.text]), [[at.path, '']])

  // Both changed: a list has no `updated`, so the list wins.
  const both = mergeFiles([{ ...again.todos[0], title: 'Kanso title', updatedAt: T0 + 40 }], [{ ...at, text: item('List title') }], [dir], again.synced, T0 + 50, () => 'new')
  assert.equal(both.todos[0].title, 'List title')

  // A list with lines that do not read keeps its missing items; otherwise a missing item is a removed to-do.
  assert.equal(mergeFiles(again.todos, [], [dir], again.synced, T0, () => 'new', new Set(), new Set([file])).summary.removed, 0)
  assert.equal(mergeFiles(again.todos, [], [dir], again.synced, T0, () => 'new').summary.removed, 1)

  const orphan = { path: listPath(file, 'WEB-2'), project: 'web', text: '---\nref: WEB-2\ntitle: Child\nparent: WEB-99\nstatus: ready\n---\n' }
  assert.deepEqual(mergeFiles([], [orphan], [dir], {}, T0, () => 'c').summary.errors, [
    { file, error: 'WEB-2: parent WEB-99: no to-do has that address' }
  ])
})

test('a protected list item stays with its record while its line does not read, and goes once the line is gone', () => {
  const dir = '/repo/web/todos'
  const path = listPath(`${dir}/todo-list.md`, 'WEB-1')
  const read = mergeFiles([], [{ path, project: 'web', text: '---\nref: WEB-1\ntitle: Fix login\nstatus: ready\n---\n' }], [dir], {}, T0, () => 'a1')
  assert.equal(read.todos.length, 1)
  // Its line became `- [] WEB-1 Fix login`: not read, its address on an error line.
  const kept = mergeFiles(read.todos, [], [dir], read.synced, T0 + 10, () => 'x', new Set(), new Set(), new Set([path]))
  assert.equal(kept.summary.removed, 0)
  assert.deepEqual(kept.todos, read.todos)
  assert.deepEqual(kept.synced, read.synced)
  const gone = mergeFiles(kept.todos, [], [dir], kept.synced, T0 + 20, () => 'x')
  assert.equal(gone.summary.removed, 1)
  assert.deepEqual(gone.todos, [])
  assert.deepEqual(gone.synced, {})
})

test('a file read without a record finds its to-do by id, then by address, and moves it into the project', () => {
  const dir = '/repo/web/todos'
  const text = '---\nref: WEB-1\ntitle: Fix login\nstatus: ready\n---\n'
  const loose = todo({ id: 'a1', project: null })
  const first = mergeFiles([loose], [{ path: `${dir}/fix-login.md`, project: 'web', text }], [dir], {}, T0, () => 'new')
  assert.deepEqual([first.summary.added, first.todos.length], [0, 1])
  assert.deepEqual([first.todos[0].id, first.todos[0].project], ['a1', 'web'])
  // Read again with its record: still one.
  const again = mergeFiles(first.todos, [{ path: `${dir}/fix-login.md`, project: 'web', text }], [dir], first.synced, T0 + 10, () => 'newer')
  assert.deepEqual([again.summary.added, again.todos.length], [0, 1])

  // By id alone, without an address in the file.
  const byId = mergeFiles([loose], [{ path: `${dir}/a1.md`, project: 'web', text: '---\nid: a1\ntitle: Fix login\n---\n' }], [dir], {}, T0, () => 'new')
  assert.deepEqual([byId.summary.added, byId.todos.map((t) => [t.id, t.project])], [0, [['a1', 'web']]])

  // A to-do in another project does not give its address away.
  const other = todo({ id: 'b2', project: 'api' })
  const unmatched = mergeFiles([other], [{ path: `${dir}/fix-login.md`, project: 'web', text }], [dir], {}, T0, () => 'new')
  assert.equal(unmatched.summary.added, 1)
  assert.deepEqual(unmatched.todos.map((t) => [t.id, t.project]), [['b2', 'api'], ['new', 'web']])
})

test('conflicts read back with the edit that was not written; malformed ones are dropped', () => {
  const mine = { ...fileFields(todo({ id: 'a1', title: 'Mine', status: 'done', doneAt: T0 + 5 })), parent: 'WEB-9', extra: 'owner: sam' }
  const read = parseConflicts({
    a1: { file: '/repo/web/todos/todo-list.md#WEB-1', mine, at: T0 },
    b2: { file: '/repo/web/todos/WEB-2.md', mine: { title: 'no id' }, at: T0 },
    c3: { file: '', mine, at: T0 },
    d4: { file: 'x.md', mine, at: 'later' }
  })
  assert.deepEqual(read, { a1: { file: '/repo/web/todos/todo-list.md#WEB-1', mine, at: T0 } })
  assert.deepEqual(parseConflicts(null), {})
  assert.deepEqual(parseConflicts([]), {})
})

test('a conflict reads back with the fields its edit changed; unknown names are dropped', () => {
  const mine = fileFields(todo({ id: 'a1', priority: 'low' }))
  const read = parseConflicts({ a1: { file: 'x.md', mine, at: T0, fields: ['priority', 'owner', 'priority'] }, b2: { file: 'y.md', mine, at: T0, fields: 'all' } })
  assert.deepEqual(read.a1.fields, ['priority'])
  assert.equal('fields' in read.b2, false, 'not a list: every field')
})

test('applyMine takes the edit’s fields and keeps address, parent, place and sessions', () => {
  const local = todo({ id: 'a1', ref: 'WEB-1', title: 'File title', parentId: 'p', order: 3, notes: 'file notes' })
  const mine = fileFields(todo({ id: 'a1', ref: 'WEB-7', title: 'Mine', status: 'done', priority: 'high', tags: ['ui'], notes: 'my notes', doneAt: T0 + 5 }))
  const applied = applyMine(local, mine, T0 + 100)
  assert.deepEqual(applied, { ...local, title: 'Mine', status: 'done', priority: 'high', tags: ['ui'], notes: 'my notes', doneAt: T0 + 5, updatedAt: T0 + 100 })
  assert.equal(applyMine(local, { ...mine, doneAt: null }, T0 + 100).doneAt, T0 + 100, 'done without a date is done now')
  assert.equal(applyMine({ ...local, status: 'done', doneAt: T0 }, { ...mine, status: 'ready', doneAt: null }, T0 + 100).doneAt, null)
})

test('applyMine with the edited fields keeps a change the file made to another field', () => {
  const local = todo({ id: 'a1', ref: 'EEL-1', title: 'Fix login on Safari 17', priority: 'high' })
  const mine = fileFields(todo({ id: 'a1', ref: 'EEL-1', title: 'Fix login on Safari', priority: 'low' }))
  assert.deepEqual(applyMine(local, mine, T0 + 100, ['priority']), { ...local, priority: 'low', updatedAt: T0 + 100 })
  const done = applyMine(local, { ...mine, status: 'done', doneAt: T0 + 5 }, T0 + 100, ['status'])
  assert.deepEqual([done.title, done.priority, done.status, done.doneAt], ['Fix login on Safari 17', 'high', 'done', T0 + 5])
})

test('writeRefusal tells a changed or gone file from one that does not parse or holds another to-do', () => {
  const a = fileFields(todo({ id: 'a', title: 'Mine', updatedAt: T0 + 10 }))
  const rec = { id: 'a', hash: fileHash(fileFields(todo({ id: 'a' }))), project: 'web' }
  assert.equal(writeRefusal(null, a, undefined), null)
  assert.equal(writeRefusal(null, a, rec), 'gone')
  assert.equal(writeRefusal(serializeTodo(todo({ id: 'a' })), a, rec), null)
  assert.equal(writeRefusal(serializeTodo(todo({ id: 'a', title: 'Pulled', updatedAt: T0 + 20 })), a, rec), 'changed')
  assert.equal(writeRefusal(serializeTodo(todo({ id: 'a', title: 'Older', updatedAt: T0 + 5 })), a, rec), 'changed', 'its updated does not matter')
  assert.equal(writeRefusal('---\ntitle: half\nstatus: soon\n---\n', a, rec), 'unparseable')
  assert.equal(writeRefusal(serializeTodo(todo({ id: 'other' })), a, rec), 'other')
})
