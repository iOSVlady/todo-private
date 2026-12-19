import { assert, test } from 'orca/testing'
import { handoffText, parseQuickAdd, STATUSES, type Todo } from '../model'
import { isListFile, parseList } from '../listfile'
import { parseTodoFile, serializeTodo } from '../todofile'
import { esc, unesc } from './html'
import { AGENT_BRIEF, GUIDE_SECTIONS, guideHtml, LIST_EXAMPLE, QUICK_ADD_EXAMPLES } from './guide'

const todo: Todo = {
  id: 'a1',
  ref: 'WEB-12',
  title: 'Fix login',
  status: 'ready',
  priority: 'high',
  tags: ['auth'],
  description: 'Done when Safari logs in.',
  notes: 'Asked Sam',
  links: ['https://github.com/acme/web/issues/7'],
  sessions: [],
  assignee: null,
  comments: [],
  review: null,
  progress: null,
  project: 'Web',
  order: 0,
  createdAt: 0,
  updatedAt: 0,
  doneAt: null,
  parentId: null
}

test('the Guide has its sections in order, with the back button and title', () => {
  const html = guideHtml('<div class="d-nav">nav</div>', null)
  assert.ok(html.startsWith('<div class="d-nav">nav</div>'))
  assert.match(html, /<h1 class="page-title">Guide<\/h1>/)
  const titles = [...html.matchAll(/<h2 class="guide-h"[^>]*>([^<]+)<\/h2>/g)].map((m) => m[1])
  assert.deepEqual(titles, ['Basics', 'New to-do', 'Keys and gestures', 'Working with agents', 'To-dos as files', 'List files', 'Good practice', 'For your agent'])
  assert.deepEqual(GUIDE_SECTIONS.map((s) => s.title), titles)
  assert.ok(GUIDE_SECTIONS.find((s) => s.id === 'practice')!.items.length <= 6, 'good practice stays short')
  assert.ok(!/\{\w+\}/.test(html), 'every icon placeholder is filled')
})

test('the files section explains front matter and .kansoignore', () => {
  const ids = GUIDE_SECTIONS.map((s) => s.id)
  assert.equal(ids.indexOf('files'), ids.indexOf('agents') + 1)
  const html = guideHtml('', null)
  assert.match(html, /<section class="guide-sec" id="g-files"/)
  const files = GUIDE_SECTIONS.find((s) => s.id === 'files')!
  const text = [files.lead, ...files.items].join(' ')
  assert.ok(text.includes('front matter') && text.includes('`.kansoignore`'))
  const parsed = parseTodoFile(files.code!.join('\n') + '\n')
  assert.ok(typeof parsed === 'object' && parsed.title === 'Fix login on Safari', 'the example is a to-do file')
})

test('the list files section shows a list file as Private Todo reads it; the files section names repo-declared folders', () => {
  const ids = GUIDE_SECTIONS.map((s) => s.id)
  assert.equal(ids.indexOf('lists'), ids.indexOf('files') + 1)
  const lists = GUIDE_SECTIONS.find((s) => s.id === 'lists')!
  const text = [lists.lead, ...lists.items].join(' ')
  for (const part of ['`kanso: list`', '`## Backlog`', '`## Done`', '`[x]`', 'sub-issue', '`!high`', '`#label`', '`key:value`', '**Move to its own file**', 'separate files'])
    assert.ok(text.includes(part), part)
  for (const part of ['A `Notes:` line', '`done:2026-12-06`', '`created:`', 'within a few seconds', 'a bar at the top of the list', 'Common mistakes', '`- [] `', '`!urgent`', '`@done`', 'renumbering addresses', 'deleting a finished line'])
    assert.ok(text.includes(part), part)
  const files = GUIDE_SECTIONS.find((s) => s.id === 'files')!.items.join(' ')
  for (const part of ['`.kanso/config.json`', '**Default folder**', '**Use as list**', '`prefix`', '`project`', 'existing ones keep their addresses']) {
    assert.ok(files.includes(part), part)
  }
  const example = LIST_EXAMPLE.join('\n') + '\n'
  assert.ok(isListFile(example))
  const { items, errors } = parseList(example)
  assert.deepEqual(errors, [])
  assert.deepEqual(
    items.map((i) => [i.ref, i.status, i.parent]),
    [['GEN-2', 'doing', null], ['GEN-5', 'done', 'GEN-2'], ['GEN-7', 'review', 'GEN-2'], ['GEN-9', 'ready', null]]
  )
  const [ship, tokens, drawer] = items
  assert.equal(ship.title, 'Ship dark mode')
  assert.equal(ship.priority, 'high')
  assert.deepEqual(ship.tags, ['ui'])
  assert.deepEqual(ship.links, ['https://github.com/acme/web/issues/42'])
  assert.equal(ship.description, 'Follow the Orca theme in every view.')
  assert.equal(ship.notes, 'Safari still flashes white on load.')
  assert.equal(tokens.done, '2026-12-06')
  assert.equal(drawer.done, null)
  assert.ok(ship.extra.includes('due') && ship.extra.includes('2026-12-20'), 'key:value is kept')
  assert.equal(drawer.priority, 'med')
  assert.ok(guideHtml('', null).includes(`<span class="gl">${esc('  - [x] GEN-5 Theme tokens #ui done:2026-12-06')}</span>`), 'the example shows with its indent')
})

test('quick add examples still parse (bots and the CLI use the syntax)', () => {
  assert.equal(QUICK_ADD_EXAMPLES.length, 2)
  const [first, second] = QUICK_ADD_EXAMPLES.map(parseQuickAdd)
  assert.deepEqual(first, { title: 'Fix login on Safari', priority: 'high', tags: ['auth'], links: [], project: 'web', parent: null })
  assert.deepEqual(second.links, ['https://github.com/acme/web/issues/42'])
  assert.equal(second.priority, 'low')
})

test('the agent instructions match the hand-off and the file format', () => {
  const head = handoffText(todo).split('\n')[0]
  assert.equal(head, 'Private Todo to-do WEB-12: Fix login')
  assert.ok(AGENT_BRIEF.includes('`Private Todo to-do <ADDRESS>: <title>`'))
  for (const part of ['Notes:', 'Links:']) assert.ok(handoffText(todo).includes(part) && AGENT_BRIEF.includes(`\`${part}\``), part)
  assert.ok(handoffText(todo, '/r/.kanso/todos/WEB-12.md').includes('File: /r/.kanso/todos/WEB-12.md'))
  assert.ok(AGENT_BRIEF.includes('connected to a folder') && AGENT_BRIEF.includes('`<ADDRESS>.md`'), 'names the connected folder and the file names')
  assert.match(AGENT_BRIEF, /Files keep their names/)
  assert.match(AGENT_BRIEF, /An address a file already has is kept as written/)
  const keys = [...serializeTodo(todo).matchAll(/^([a-z]+):/gm)].map((m) => m[1])
  for (const key of keys) assert.ok(AGENT_BRIEF.includes(`\`${key}\``), `front matter ${key}`)
  assert.ok(AGENT_BRIEF.includes(`(${STATUSES.join(', ')})`), 'every status')
  const fence = /```md\n([\s\S]*?)```/.exec(AGENT_BRIEF)?.[1] ?? ''
  const added = parseTodoFile(fence)
  assert.ok(typeof added === 'object' && added.title === 'What needs doing', 'a title alone makes a to-do')
  assert.match(AGENT_BRIEF, /development loads only: `orca plugin dev request local\.todo-private /)
})

test('the agent instructions explain adding and updating a line in a list file', () => {
  const fences = [...AGENT_BRIEF.matchAll(/```md\n([\s\S]*?)```/g)].map((m) => m[1])
  assert.equal(fences.length, 2)
  assert.ok(isListFile(fences[1]))
  assert.equal(parseList(fences[1]).items.length, 4)
  for (const part of [
    '`kanso: list`',
    '`## Backlog`, `## Ready`, `## Doing`, `## Review` or `## Done`',
    '`- [ ] <ADDRESS> <title>`',
    '`!high`',
    '`#label`',
    '`key:value`',
    'an indented checkbox is a sub-issue',
    'add one line at the end of its section, without an address',
    'change only its own lines',
    'Keep every address as written; never renumber',
    'A line `Notes:` under the description starts its notes',
    '`done:YYYY-MM-DD`',
    'Private Todo reads file changes within a few seconds'
  ])
    assert.ok(AGENT_BRIEF.includes(part), part)
})

test('the agent instructions list the common mistakes, one line each', () => {
  const mistakes = AGENT_BRIEF.split('Common mistakes in a list file:\n\n')[1]?.split('\n\n')[0].split('\n') ?? []
  const expected = ['`- [] `', '`!urgent`', '`@done`', 'Renumbering addresses', 'Deleting a finished line']
  assert.equal(mistakes.length, expected.length)
  expected.forEach((part, i) => assert.ok(mistakes[i].startsWith('- ') && mistakes[i].includes(part), part))
})

test('the instructions copy as written and show as monospace with a Copy button', () => {
  const html = guideHtml('', null)
  assert.match(html, /<button class="text-btn guide-copy copy-btn" type="button" data-action="copy-brief"/)
  const shown = [...html.matchAll(/<span class="gl(?: is-item)?">([^<]*)<\/span>/g)].map((m) => m[1])
  assert.ok(shown.map(unesc).join('\n').includes(AGENT_BRIEF.trimEnd().replace(/^$/gm, ' ')), 'every line shows')
  assert.match(guideHtml('', 'ok'), /guide-copy copy-btn is-copied/)
  assert.match(guideHtml('', 'failed'), /Copy failed/)
})

test('no long unbroken words: nothing pushes the narrow panel sideways', () => {
  const words = [AGENT_BRIEF, ...QUICK_ADD_EXAMPLES, ...GUIDE_SECTIONS.flatMap((s) => [s.lead ?? '', s.after ?? '', ...s.items])].join(' ').split(/\s+/)
  const long = words.filter((w) => w.length > 30)
  assert.deepEqual(long, [])
})
