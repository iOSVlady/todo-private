import { assert, test } from 'orca/testing'
import {
  sortTodos,
  addTodo,
  agentPrompt,
  asPaste,
  applyAgentEvent,
  checklist,
  handoffText,
  linkSession,
  followScope,
  matchesScope,
  moveTodo,
  normalizeLink,
  parsePatch,
  parseScope,
  parseQuickAdd,
  parseTagColors,
  parseTodos,
  priorityCounts,
  SESSIONS_MAX,
  statusBarText,
  TAG_COLORS,
  tagColor,
  todoChecklist,
  childrenOf,
  parentOf,
  parentProblem,
  removeChecklistItem,
  subProgress,
  toggleChecklistItem,
  toggledStatus,
  unlinkSession,
  updateTodo,
  REF_PATTERN,
  repoLabel,
  repoOf,
  scopesOf,
  visibleTodos,
  workspaceKey,
  type Session,
  type Todo
} from './model'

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

const session = (over: Partial<Session>): Session => ({
  workspaceId: 'w1',
  workspace: 'web',
  branch: 'main',
  agent: 'claude',
  terminalId: null,
  sessionId: null,
  state: null,
  at: 0,
  ...over
})

const { at: _at, ...unlinked } = session({})

const ids = (list: readonly Todo[]): string[] => list.map((t) => t.id)

test('quick add pulls tags, priority and links out of the title', () => {
  const none = { links: [], project: null, parent: null }
  assert.deepEqual(parseQuickAdd('Fix login #Auth !high #auth'), { title: 'Fix login', priority: 'high', tags: ['auth'], ...none })
  assert.deepEqual(parseQuickAdd('Close #123 !m'), { title: 'Close #123', priority: 'med', tags: [], ...none })
  assert.deepEqual(parseQuickAdd('Mail !boss'), { title: 'Mail !boss', priority: null, tags: [], ...none })
  assert.deepEqual(parseQuickAdd('Review https://github.com/acme/web/pull/7, then acme/web#42 #review'), {
    title: 'Review then',
    priority: null,
    tags: ['review'],
    links: ['https://github.com/acme/web/pull/7', 'https://github.com/acme/web/issues/42'],
    project: null,
    parent: null
  })
})

test('links are http(s) URLs, bare github.com/gitlab.com paths, or owner/repo#123', () => {
  assert.equal(normalizeLink('https://github.com/acme/web/issues/42).'), 'https://github.com/acme/web/issues/42')
  assert.equal(normalizeLink('github.com/acme/web'), 'https://github.com/acme/web')
  assert.equal(normalizeLink('acme/web#42'), 'https://github.com/acme/web/issues/42')
  assert.equal(normalizeLink('http://localhost:3000'), null, 'needs a real host')
  for (const notLink of ['javascript:alert(1)', 'ftp://x.dev/a', 'and/or', '#42', 'e.g.']) assert.equal(normalizeLink(notLink), null, notLink)
})

test('a new to-do goes last in To do and needs a title', () => {
  const list = [todo({ id: 'a', order: 4 }), todo({ id: 'b', status: 'done', order: 9 })]
  const added = addTodo(list, 'Ship #release !h', 1, 'n')
  assert.equal(added?.order, 5)
  assert.equal(added?.status, 'ready')
  assert.equal(addTodo(list, '  #only !h ', 1, 'n'), null)
})

test('a new status puts the to-do first there; Done stamps doneAt, leaving it clears it', () => {
  const list = [todo({ id: 'a', order: 0 }), todo({ id: 'b', status: 'done', order: 3, doneAt: 1 })]
  const done = updateTodo(list, 'a', { status: 'done' }, 42)!
  assert.equal(done.todo.doneAt, 42)
  assert.equal(done.todo.order, 2, 'first among done')
  const reopened = updateTodo(done.todos, 'a', { status: 'doing' }, 50)!
  assert.equal(reopened.todo.doneAt, null)
  assert.equal(updateTodo(list, 'b', { title: 'Renamed' }, 60)!.todo.doneAt, 1, 'other edits keep doneAt')
  assert.equal(updateTodo(list, 'missing', { status: 'done' }, 1), null)
})

test('moving places a to-do before another, at the end, or into another status', () => {
  const list = [todo({ id: 'a', order: 0 }), todo({ id: 'b', order: 1 }), todo({ id: 'c', order: 2 })]
  assert.deepEqual(ids(visibleTodos(moveTodo(list, 'c', 'ready', 'a', 1)!.todos, 'active', '')), ['c', 'a', 'b'])
  assert.deepEqual(ids(visibleTodos(moveTodo(list, 'a', 'ready', 'c', 1)!.todos, 'active', '')), ['b', 'a', 'c'])
  assert.deepEqual(ids(visibleTodos(moveTodo(list, 'a', 'ready', null, 1)!.todos, 'active', '')), ['b', 'c', 'a'])
  const doing = moveTodo(list, 'b', 'doing', null, 1)!
  assert.equal(doing.todo.status, 'doing')
  assert.equal(moveTodo(list, 'missing', 'ready', null, 1), null)
})

test('a patch from outside is checked field by field', () => {
  assert.deepEqual(
    parsePatch({ id: 'x', title: '  New  ', status: 'doing', priority: null, tags: ['#A', 'a', ' '], description: 'd', notes: 'n' }),
    { title: 'New', status: 'doing', priority: null, tags: ['a'], description: 'd', notes: 'n' }
  )
  assert.deepEqual(parsePatch({ links: ['acme/web#42', 'https://github.com/acme/web/pull/7', 'acme/web#42'] }), {
    links: ['https://github.com/acme/web/issues/42', 'https://github.com/acme/web/pull/7']
  })
  for (const bad of [
    { status: 'finished' },
    { title: '' },
    { priority: 'urgent' },
    { notes: 3 },
    { description: 'x'.repeat(20_001) },
    { links: ['javascript:alert(1)'] },
    { links: 'https://x.dev' }
  ]) {
    assert.equal(typeof parsePatch(bad), 'string', JSON.stringify(bad).slice(0, 40))
  }
  assert.equal(typeof parsePatch([]), 'string')
})

test('views filter by status, priority and search (title, labels, description, notes)', () => {
  const list = [
    todo({ id: 'h', priority: 'high', order: 1 }),
    todo({ id: 'hDone', priority: 'high', status: 'done', doneAt: 1 }),
    todo({ id: 'w', status: 'doing', description: 'see the wiki', order: 0 }),
    todo({ id: 'n', notes: 'call Sam', tags: ['ops'] })
  ]
  assert.deepEqual(ids(visibleTodos(list, 'active', '', 'high')), ['h'])
  assert.deepEqual(ids(visibleTodos(list, 'all', '', 'high')).sort(), ['h', 'hDone'])
  assert.deepEqual(ids(visibleTodos(list, 'active', 'wiki')), ['w'])
  assert.deepEqual(ids(visibleTodos(list, 'active', 'sam')), ['n'])
  assert.deepEqual(ids(visibleTodos(list, 'active', '#ops')), ['n'])
  assert.deepEqual(priorityCounts(list), { high: 2, med: 0, low: 0, none: 2 })
})

test('checklists count and tick across description and notes', () => {
  const md = '- [ ] one\n- [x] two\n  * [X] nested\n- not a task\n```\n- [ ] in code\n```'
  assert.deepEqual(checklist(md), { done: 2, total: 4 })
  assert.equal(toggleChecklistItem(md, 0).split('\n')[0], '- [x] one')
  assert.equal(toggleChecklistItem(md, 2).split('\n')[2], '  * [ ] nested')
  assert.equal(toggleChecklistItem(md, 9), md, 'an unknown index changes nothing')
  assert.deepEqual(todoChecklist(todo({ description: '- [x] a', notes: '- [ ] b\n- [ ] c' })), { done: 1, total: 3 })
})

test('the status bar counts open (backlog included), in progress and in review', () => {
  const list = [todo({ status: 'doing' }), todo({}), todo({ status: 'review' }), todo({ status: 'backlog' }), todo({ status: 'done' })]
  assert.equal(statusBarText(list).text, '4 open · 1 in progress · 1 in review')
  assert.equal(statusBarText([]).text, 'No open to-dos')
})

test('the box ticks any open status done, and done back to ready; add can start in the backlog', () => {
  for (const status of ['backlog', 'ready', 'doing', 'review'] as const) assert.equal(toggledStatus(todo({ status })), 'done')
  assert.equal(toggledStatus(todo({ status: 'done' })), 'ready')
  assert.equal(addTodo([], 'Later', 1, 'x', null, 'backlog')?.status, 'backlog')
  assert.equal(addTodo([], 'Now', 1, 'y')?.status, 'ready')
})

test('stored data with the wrong shape is dropped; older records still read', () => {
  const parsed = parseTodos([
    { id: 'a', title: 'Ok', priority: 'urgent', tags: ['t', 3] },
    { id: 'b', title: 'Old done', done: true, doneAt: 7 },
    { id: 'c', title: 'Old to do', status: 'todo' },
    { id: 1 },
    null
  ])
  assert.deepEqual(parsed, [
    todo({ id: 'a', title: 'Ok', tags: ['t'], order: 0 }),
    todo({ id: 'b', title: 'Old done', status: 'done', doneAt: 7, updatedAt: 7, order: 1 }),
    todo({ id: 'c', title: 'Old to do', status: 'ready', order: 2 })
  ])
  assert.deepEqual(parseTodos('garbage'), [])
})

test('an address takes a prefix of 1 to 6 and a number from 1; stored ones are kept', () => {
  assert.ok(REF_PATTERN.test('K-1'))
  assert.ok(REF_PATTERN.test('TASK-12'))
  assert.ok(REF_PATTERN.test('ABCDEF-7'))
  assert.ok(!REF_PATTERN.test('ABCDEFG-1'), 'seven letters is too many')
  assert.ok(!REF_PATTERN.test('TASK-0'))
  assert.equal(parseTodos([{ id: 'a', title: 'A', ref: 'TASK-12' }])[0].ref, 'TASK-12')
  assert.equal(parseTodos([{ id: 'a', title: 'A', ref: 'too-long-prefix-1' }])[0].ref, '')
})

test('+project in quick add, the focused project as a default, one spelling per project', () => {
  assert.equal(parseQuickAdd('Ship +Nova !h').project, 'Nova')
  assert.equal(parseQuickAdd('Ship c++ code').title, 'Ship c++ code', 'a plus inside a word stays')
  const list = [todo({ id: 'a', project: 'Nova' })]
  assert.equal(addTodo(list, 'Ship +nova', 1, 'n')?.project, 'Nova', 'matches the existing spelling')
  assert.equal(addTodo(list, 'Ship', 1, 'n', 'Atlas')?.project, 'Atlas', 'the focused project')
  assert.equal(addTodo(list, 'Ship +helios', 1, 'n', 'Atlas')?.project, 'helios', '+project wins')
  assert.equal(updateTodo(list, 'a', { project: 'nova' }, 1)?.todo.project, 'nova', 'renaming its own case is allowed')
  assert.deepEqual(parsePatch({ project: '  ' }), { project: null })
  assert.equal(typeof parsePatch({ project: 3 }), 'string')
})

test('scopes focus on a project, no project, or a repository a to-do links to', () => {
  const list = [
    todo({ id: 'o', project: 'Nova', links: ['https://github.com/acme/web/pull/7'] }),
    todo({ id: 'i', project: 'Atlas', status: 'done', doneAt: 1 }),
    todo({ id: 'n', links: ['https://gitlab.com/group/app/-/issues/3', 'https://docs.dev'] })
  ]
  const ids = (scope: string): string[] => list.filter((t) => matchesScope(t, parseScope(scope))).map((t) => t.id)
  assert.deepEqual(ids('all'), ['o', 'i', 'n'])
  assert.deepEqual(ids('project:nova'), ['o'], 'any case')
  assert.deepEqual(ids('none'), ['n'])
  assert.deepEqual(ids('repo:acme/web'), ['o'])
  assert.deepEqual(ids('repo:group/app'), ['n'])
  assert.equal(parseScope('bogus'), 'all')
  assert.equal(repoOf('https://docs.dev/a/b'), null)
  assert.deepEqual(scopesOf(list), {
    projects: [
      { name: 'Atlas', open: 0 },
      { name: 'Nova', open: 1 }
    ],
    repos: [
      { name: 'acme/web', open: 1 },
      { name: 'group/app', open: 1 }
    ],
    workspaces: [],
    noProject: 1
  })
})

test('a local repo path shows as its folder; other repos as given', () => {
  assert.equal(repoLabel('/Users/sam/Workspaces/agent-monitor/'), 'agent-monitor')
  assert.equal(repoLabel('~/code/web'), 'web')
  assert.equal(repoLabel('C:\\src\\api'), 'api')
  assert.equal(repoLabel('acme/web'), 'acme/web')
})

test('following a workspace focuses its repo’s project, else the repo when a to-do links it, else all work', () => {
  const records = [
    { name: 'Web', repo: 'acme/web', folder: null },
    { name: 'Site', repo: 'ACME/Web', folder: 'agent/todos' },
    { name: 'Api', repo: 'acme/api', folder: null },
    { name: 'App', repo: 'acme/api', folder: null }
  ]
  const list = [todo({ links: ['https://github.com/Acme/Docs/issues/4'] })]
  assert.equal(followScope({ project: 'acme/web' }, records, list), 'project:Site', 'any case; the one with a folder')
  assert.equal(followScope({ project: 'acme/api' }, records, list), 'project:Api', 'else the first by name')
  assert.equal(followScope({ project: 'acme/docs' }, records, list), 'repo:Acme/Docs', 'a repo a to-do links, as linked')
  assert.equal(followScope({ project: 'acme/mobile' }, records, list), 'all')
  assert.equal(followScope({ project: null }, records, list), 'all', 'a workspace without a repo')
  assert.equal(followScope(null, records, list), 'all', 'no workspace')
  // Worktrees of one repo are rows of their own with the same repo.
  const rows = [
    { id: 'ws-1', project: 'acme/web' },
    { id: 'ws-2', project: 'acme/web' }
  ]
  assert.equal(followScope(rows[0], records, list), followScope(rows[1], records, list))
})

test('the followed workspace changes with its id, not with its terminals', () => {
  // Payloads carry terminals too; the key ignores them.
  const context = { workspaceId: 'ws-1', branch: 'main', displayName: 'web', terminals: [{ id: 't1' }] }
  const renamed = { ...context, terminals: [{ id: 't1', title: 'renamed' }, { id: 't2' }] }
  const closed = { ...context, terminals: [] }
  assert.equal(workspaceKey(renamed), workspaceKey(context))
  assert.equal(workspaceKey(closed), workspaceKey(context))
  assert.notEqual(workspaceKey({ ...context, workspaceId: 'ws-2' }), workspaceKey(context))
  assert.equal(workspaceKey(null), null)
  const main = { branch: 'main', displayName: 'web', terminals: [] }
  const dev = { ...main, branch: 'dev' }
  assert.notEqual(workspaceKey(main), workspaceKey(dev), 'without an id, name and branch')
})

test('project records list empty projects; a linked repo is a repo focus that holds its project', () => {
  const list = [todo({ id: 'w', project: 'web' }), todo({ id: 'l', links: ['https://github.com/acme/web/issues/1'] })]
  const records = [
    { name: 'Web', repo: 'acme/web' },
    { name: 'Docs', repo: null }
  ]
  const repos = new Map([['web', 'acme/web']])
  assert.deepEqual(list.filter((t) => matchesScope(t, 'repo:ACME/web', repos)).map((t) => t.id), ['w', 'l'])
  assert.deepEqual(list.filter((t) => matchesScope(t, 'repo:acme/web')).map((t) => t.id), ['l'], 'without records, links only')
  const scopes = scopesOf(list, records)
  assert.deepEqual(scopes.projects, [
    { name: 'Docs', open: 0 },
    { name: 'Web', open: 1 }
  ])
  assert.deepEqual(scopes.repos, [{ name: 'acme/web', open: 2 }])
})

test('linking a session puts it first, replaces the same terminal or session, and caps the list', () => {
  const list = [
    todo({ id: 'a', sessions: [session({ terminalId: 't1', sessionId: 's1', at: 1 }), session({ sessionId: 's2', at: 2 })] }),
    todo({ id: 'r', status: 'review' })
  ]
  const byTerminal = linkSession(list, 'a', { ...unlinked, terminalId: 't1', state: 'blocked' }, 10)!.todo
  assert.deepEqual(byTerminal.sessions, [
    session({ terminalId: 't1', sessionId: 's1', state: 'blocked', at: 10 }),
    session({ sessionId: 's2', at: 2 })
  ], 'keeps the known session id')
  assert.equal(byTerminal.status, 'ready', 'only a working agent starts it')

  const bySession = linkSession(list, 'a', { ...unlinked, terminalId: 't3', sessionId: 's2', state: 'working' }, 11)!.todo
  assert.deepEqual(bySession.sessions.map((s) => [s.terminalId, s.sessionId]), [['t3', 's2'], ['t1', 's1']])
  assert.equal(bySession.status, 'doing')
  assert.equal(linkSession(list, 'r', { ...unlinked, terminalId: 't4', state: 'working' }, 1)!.todo.status, 'review')

  let many: Todo[] = list
  for (let n = 0; n < SESSIONS_MAX + 2; n++) many = linkSession(many, 'a', { ...unlinked, terminalId: `n${n}` }, n)!.todos
  const capped = many.find((t) => t.id === 'a')!.sessions
  assert.equal(capped.length, SESSIONS_MAX)
  assert.equal(capped[0].terminalId, `n${SESSIONS_MAX + 1}`, 'newest first')
  assert.equal(linkSession(list, 'missing', unlinked, 1), null)
})

test('unlinking a session by its key', () => {
  const list = [todo({ id: 'a', sessions: [session({ terminalId: 't1' }), session({ sessionId: 's2' }), session({ workspaceId: 'w9' })] })]
  assert.deepEqual(unlinkSession(list, 'a', 's2', 1)!.todo.sessions.map((s) => s.terminalId ?? s.workspaceId), ['t1', 'w9'])
  assert.equal(unlinkSession(list, 'a', 'w9', 1)!.todo.sessions.length, 2)
  assert.equal(unlinkSession(list, 'a', 'nope', 1), null)
  assert.equal(unlinkSession(list, 'missing', 't1', 1), null)
})

test('agent events update matching sessions and move the to-do', () => {
  const list = [
    todo({ id: 'ready', sessions: [session({ terminalId: 't1' })] }),
    todo({ id: 'review', status: 'review', sessions: [session({ sessionId: 's2' })] }),
    todo({ id: 'doing', status: 'doing', sessions: [session({ terminalId: 't4', state: 'working' })] }),
    todo({ id: 'done', status: 'done', doneAt: 1, sessions: [session({ terminalId: 't9' })] })
  ]
  const of = (todos: Todo[] | null, id: string): Todo => todos!.find((t) => t.id === id)!

  const started = applyAgentEvent(list, { terminalId: 't1', state: 'working' }, 5)
  assert.equal(of(started, 'ready').status, 'doing')
  assert.deepEqual(of(started, 'ready').sessions, [session({ terminalId: 't1', state: 'working', at: 5 })])

  const resumed = applyAgentEvent(list, { terminalId: 't5', sessionId: 's2', state: 'working' }, 6)
  assert.equal(of(resumed, 'review').status, 'doing', 'by session id, back from review')
  assert.equal(of(resumed, 'review').sessions[0].terminalId, 't5')

  assert.equal(of(applyAgentEvent(list, { terminalId: 't4', state: 'done', outcome: 'success' }, 7), 'doing').status, 'review')
  const failed = applyAgentEvent(list, { terminalId: 't4', state: 'done', outcome: 'failure' }, 7)
  assert.equal(of(failed, 'doing').status, 'doing')
  assert.equal(of(failed, 'doing').sessions[0].state, 'done')
  assert.equal(of(applyAgentEvent(list, { terminalId: 't1', state: 'done' }, 7), 'ready').status, 'ready', 'review only from in progress')
  assert.equal(of(applyAgentEvent(list, { terminalId: 't4', state: 'blocked' }, 7), 'doing').status, 'doing')

  assert.equal(applyAgentEvent(list, { terminalId: 't9', state: 'working' }, 8), null, 'done to-dos are left alone')
  assert.equal(applyAgentEvent(list, { terminalId: 'nope', state: 'working' }, 8), null)
  assert.equal(applyAgentEvent(list, { state: 'working' }, 8), null)
  assert.equal(applyAgentEvent(list, { terminalId: 't4', state: 'working' }, 8), null, 'nothing changed')
})

test('every real change stamps updatedAt on that to-do only; old records derive it', () => {
  const list = [todo({ id: 'a', order: 0 }), todo({ id: 'b', order: 1 }), todo({ id: 'c', status: 'doing', order: 0 })]
  const at = (todos: readonly Todo[], id: string): number => todos.find((t) => t.id === id)!.updatedAt
  const added = addTodo(list, 'New', 3, 'n')!
  assert.equal(added.updatedAt, 3)
  assert.equal(added.createdAt, 3)

  const renamed = updateTodo(list, 'a', { title: 'Renamed' }, 5)!
  assert.equal(renamed.todo.updatedAt, 5)
  assert.equal(at(renamed.todos, 'b'), 0)
  assert.equal(updateTodo(list, 'a', { title: 'x', tags: [] }, 5)!.todo.updatedAt, 0, 'same values change nothing')

  const reordered = moveTodo(list, 'b', 'ready', 'a', 6)!
  assert.deepEqual(ids(visibleTodos(reordered.todos, 'all', '')).slice(0, 2), ['b', 'a'])
  assert.equal(reordered.todo.updatedAt, 6)
  assert.equal(at(reordered.todos, 'a'), 0, 'the to-do moved past keeps its time')
  const moved = moveTodo(list, 'a', 'doing', null, 7)!
  assert.equal(moved.todo.updatedAt, 7)
  assert.equal(at(moved.todos, 'c'), 0)

  const withSession = [todo({ id: 'a', sessions: [session({ terminalId: 't1' })] }), todo({ id: 'b' })]
  assert.equal(linkSession(withSession, 'b', { ...unlinked, terminalId: 't2' }, 8)!.todo.updatedAt, 8)
  assert.equal(unlinkSession(withSession, 'a', 't1', 9)!.todo.updatedAt, 9)
  const event = applyAgentEvent(withSession, { terminalId: 't1', state: 'blocked' }, 10)!
  assert.equal(at(event, 'a'), 10)
  assert.equal(at(event, 'b'), 0)

  const [old, reopened, stamped] = parseTodos([
    { id: 'a', title: 'Old', status: 'done', createdAt: 2, doneAt: 4 },
    { id: 'b', title: 'Reopened', status: 'ready', createdAt: 2, doneAt: 4 },
    { id: 'c', title: 'New', createdAt: 2, updatedAt: 9 }
  ])
  assert.equal(old.updatedAt, 4)
  assert.equal(reopened.updatedAt, 2)
  assert.equal(stamped.updatedAt, 9)
})

test('the agent prompt carries the title, description, notes and links', () => {
  assert.equal(
    agentPrompt(todo({ title: 'Fix login', description: 'Steps\n', notes: 'Asked Sam', links: ['https://x.dev/a', 'https://x.dev/b'] })),
    'Fix login\n\nSteps\n\nNotes:\nAsked Sam\n\nLinks:\n- https://x.dev/a\n- https://x.dev/b'
  )
  assert.equal(agentPrompt(todo({ title: 'Fix login', notes: '  ' })), 'Fix login')
})

test('the hand-off names the ref and title, the file in file mode, then the details; never a CLI line', () => {
  const t = todo({ id: 'a1', ref: 'WEB-12', title: 'Fix login', description: 'Steps', notes: 'Asked Sam', links: ['https://x.dev/a'] })
  assert.equal(
    handoffText(t, '/src/web/.kanso/todos/WEB-12.md'),
    ['Private Todo to-do WEB-12: Fix login', 'File: /src/web/.kanso/todos/WEB-12.md', 'Steps', 'Notes:\nAsked Sam', 'Links:\n- https://x.dev/a'].join('\n\n')
  )
  assert.equal(handoffText(t), ['Private Todo to-do WEB-12: Fix login', 'Steps', 'Notes:\nAsked Sam', 'Links:\n- https://x.dev/a'].join('\n\n'))
  assert.equal(handoffText(t, null), handoffText(t))
  assert.equal(handoffText(todo({ id: 'a1', title: 'x' })), 'Private Todo to-do a1: x', 'no ref yet: the id')
  assert.ok(!/orca plugin|local\./.test(handoffText(t, '/f.md')))
})

test('a hand-off goes to a terminal as one bracketed paste: CR line breaks, no control bytes to end it early', () => {
  assert.equal(asPaste('a\nb\r\nc\rd\te'), '\x1b[200~a\rb\rc\rd\te\x1b[201~')
  assert.equal(asPaste('x\x1b[201~\x03y\x7f'), '\x1b[200~x[201~y\x1b[201~')
})

test('stored sessions are read defensively; older records have none', () => {
  const [a, b] = parseTodos([
    {
      id: 'a',
      title: 'A',
      sessions: [
        { workspaceId: 'w', workspace: 'web', branch: 'main', agent: 'claude', terminalId: 't', sessionId: 5, state: 'asleep', at: 3 },
        { workspaceId: 'w2' },
        { workspace: 'no id' },
        'junk'
      ]
    },
    { id: 'b', title: 'B', sessions: 'junk' }
  ])
  assert.deepEqual(a.sessions, [
    session({ workspaceId: 'w', terminalId: 't', at: 3 }),
    session({ workspaceId: 'w2', workspace: 'w2', branch: null, agent: null })
  ])
  assert.deepEqual(b.sessions, [])
  assert.deepEqual(addTodo([], 'New', 1, 'n')?.sessions, [])
})

test('a workspace scope keeps to-dos with a session there; search finds workspace and agent', () => {
  const list = [
    todo({ id: 'a', sessions: [session({ workspace: 'web-new', at: 5 }), session({ terminalId: 't', at: 1 })] }),
    todo({ id: 'b', status: 'done', doneAt: 1, sessions: [session({ agent: 'codex', at: 2 })] }),
    todo({ id: 'c', sessions: [session({ workspaceId: 'w2', workspace: 'api' })] }),
    todo({ id: 'd' })
  ]
  assert.equal(parseScope('workspace:w1'), 'workspace:w1')
  assert.equal(parseScope('workspace:'), 'all')
  assert.deepEqual(ids(list.filter((t) => matchesScope(t, 'workspace:w1'))), ['a', 'b'])
  assert.deepEqual(scopesOf(list).workspaces, [
    { id: 'w2', name: 'api', open: 1 },
    { id: 'w1', name: 'web-new', open: 1 }
  ])
  assert.deepEqual(ids(visibleTodos(list, 'all', 'codex')), ['b'])
  assert.deepEqual(ids(visibleTodos(list, 'all', 'API')), ['c'])
})

test('labels get a stable pastel colour unless one was picked', () => {
  const auto = tagColor('backend', {})
  assert.equal(tagColor('backend', {}), auto, 'same name, same colour')
  assert.ok(TAG_COLORS.includes(auto) && auto !== 'gray')
  assert.equal(tagColor('backend', { backend: 'gray' }), 'gray')
  assert.deepEqual(parseTagColors({ a: 'green', b: '#ff0000', c: 3, '': 'red' }), { a: 'green' })
  assert.deepEqual(parseTagColors(['green']), {})
})

test('sub-issues: children oldest first, their parent while it exists, progress, and a stored parent read back', () => {
  const parent = todo({ id: 'p' })
  const list = [
    parent,
    todo({ id: 'b', parentId: 'p', createdAt: 2, status: 'done', doneAt: 3 }),
    todo({ id: 'a', parentId: 'p', createdAt: 1 }),
    todo({ id: 'other', parentId: 'gone' })
  ]
  assert.deepEqual(childrenOf(list, 'p').map((t) => t.id), ['a', 'b'])
  assert.equal(parentOf(list, list[1])?.id, 'p')
  assert.equal(parentOf(list, list[3]), null, 'a missing parent')
  assert.equal(parentOf(list, parent), null)
  assert.deepEqual(subProgress(list, 'p'), { done: 1, total: 2 })
  assert.deepEqual(subProgress(list, 'a'), { done: 0, total: 0 })
  const stored = parseTodos([{ id: 'c', title: 'C', parentId: 'p' }, { id: 'd', title: 'D', parentId: 7 }])
  assert.deepEqual(stored.map((t) => t.parentId), ['p', null])
})

test('quick add ^REF names the parent, upper-cased, and leaves the title', () => {
  const quick = parseQuickAdd('Write ^web-12 the tests')
  assert.equal(quick.parent, 'WEB-12')
  assert.equal(quick.title, 'Write the tests')
  assert.equal(parseQuickAdd('Raise ^5 ^ to x^2').parent, null)
})

test('a sub-issue starts with its parent\'s project and labels; quick add still wins and adds', () => {
  const parent = todo({ id: 'p', project: 'Web', tags: ['auth'] })
  const others = [parent, todo({ id: 'q', project: 'Api' })]
  const child = addTodo(others, 'Tests #qa', 1, 'c', null, 'ready', parent)!
  assert.equal(child.parentId, 'p')
  assert.equal(child.project, 'Web')
  assert.deepEqual(child.tags, ['auth', 'qa'])
  assert.equal(addTodo(others, 'Tests +api #auth', 1, 'c', 'Web', 'ready', parent)!.project, 'Api')
  assert.deepEqual(addTodo(others, 'Tests #auth', 1, 'c', null, 'ready', parent)!.tags, ['auth'])
  assert.equal(addTodo(others, 'Plain', 1, 'd')!.parentId, null)
})

test('sub-issues go one level deep, never under themselves', () => {
  const list = [
    todo({ id: 'p', ref: 'WEB-1' }),
    todo({ id: 'c', parentId: 'p' }),
    todo({ id: 'o' })
  ]
  assert.equal(parentProblem(list, 'o', 'p'), null)
  assert.match(parentProblem(list, 'o', 'o')!, /own parent/)
  assert.match(parentProblem(list, 'o', 'c')!, /itself a sub-issue/)
  assert.match(parentProblem(list, 'p', 'o')!, /with sub-issues/)
  assert.match(parentProblem(list, 'o', 'gone')!, /no parent/)
})

test('hand-offs name a sub-issue\'s parent and list a parent\'s sub-issues', () => {
  const parent = todo({ id: 'p', ref: 'WEB-12', title: 'Login', description: 'Safari works.' })
  const a = todo({ id: 'a', ref: 'WEB-15', title: 'Repro', parentId: 'p', status: 'done', createdAt: 1 })
  const b = todo({ id: 'b', ref: 'WEB-16', title: 'Fix', parentId: 'p', createdAt: 2 })
  const all = [parent, b, a]
  const child = handoffText(b, null, all)
  assert.ok(child.includes('Sub-issue of WEB-12: Login'))
  assert.ok(child.includes('Safari works.'))
  assert.ok(handoffText(parent, null, all).endsWith('Sub-issues:\n- WEB-15 (Done): Repro\n- WEB-16 (Ready): Fix'))
  assert.equal(handoffText(b, '/f.md'), 'Private Todo to-do WEB-16: Fix\n\nFile: /f.md')
  assert.equal(handoffText(parent), 'Private Todo to-do WEB-12: Login\n\nSafari works.')
})

test('removing a checklist item takes the right line and returns its text', () => {
  const md = 'Intro\n- [ ] one\n- [x] two\n  * [ ] nested'
  assert.deepEqual(removeChecklistItem(md, 1), { markdown: 'Intro\n- [ ] one\n  * [ ] nested', text: 'two' })
  assert.deepEqual(removeChecklistItem(md, 2), { markdown: 'Intro\n- [ ] one\n- [x] two', text: 'nested' })
  assert.deepEqual(removeChecklistItem(md, 9), { markdown: md, text: '' })
})

test('sorting keeps the dragged order for ties and puts high priority, unanswered, recent and new first', () => {
  const a = todo({ id: 'a', order: 0, priority: 'low', createdAt: 3, updatedAt: 1 })
  const b = todo({ id: 'b', order: 1, priority: 'high', createdAt: 1, updatedAt: 3 })
  const c = todo({ id: 'c', order: 2, priority: null, createdAt: 2, updatedAt: 2, comments: [{ id: 'k', author: 'bot:x', text: 'ok?', at: 1, info: false, images: [] }] })
  const ids = (list: Todo[]): string => list.map((t) => t.id).join('')
  assert.equal(ids(sortTodos([c, b, a], 'manual')), 'abc')
  assert.equal(ids(sortTodos([a, b, c], 'priority')), 'bac')
  assert.equal(ids(sortTodos([a, b, c], 'asks')), 'cab')
  assert.equal(ids(sortTodos([a, b, c], 'updated')), 'bca')
  assert.equal(ids(sortTodos([a, b, c], 'newest')), 'acb')
  assert.equal(ids(sortTodos([a, b, c], 'oldest')), 'bca')
})
