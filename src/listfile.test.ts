import { assert, test } from 'orca/testing'
import { isListFile, itemHash, listItemFile, listPath, parseList, patchList, splitListPath, type ListItem, type ListTodo } from './listfile'
import { parseTodoFile } from './todofile'

const EXAMPLE = [
  '---',
  'kanso: list',
  '---',
  '',
  '## Doing',
  '- [ ] GEN-2 Ship dark mode !high #ui acme/web#42 due:2026-12-20',
  '  Follow the system theme in every view.',
  '  - [x] GEN-5 Theme tokens #ui',
  '  - [ ] GEN-7 Details drawer !med @review',
  '',
  '## Ready',
  '- [ ] GEN-9 Rotate the deploy token !high #security',
  ''
].join('\n')

const HEAD = ['---', 'kanso: list', '---', '']
const GEN2 = ['- [ ] GEN-2 Ship dark mode !high #ui acme/web#42 due:2026-12-20', '  Follow the system theme in every view.']
const GEN5 = '  - [x] GEN-5 Theme tokens #ui'
const GEN7 = '  - [ ] GEN-7 Details drawer !med @review'
const GEN9 = '- [ ] GEN-9 Rotate the deploy token !high #security'

const item = (text: string, key: string): ListItem => {
  const found = parseList(text).items.find((i) => i.key === key)
  assert.ok(found, `no item ${key}`)
  return found
}

const todo = (over: Partial<ListTodo>): ListTodo => ({
  ref: '',
  title: 'Untitled',
  status: 'ready',
  priority: null,
  tags: [],
  links: [],
  extra: '',
  description: '',
  notes: '',
  parent: null,
  done: null,
  ...over
})

test('the list example reads into items with their sections, tokens and sub-issues', () => {
  assert.ok(isListFile(EXAMPLE))
  assert.ok(!isListFile('---\ntitle: Fix login\n---\n\nkanso: list\n'))
  const { items, errors } = parseList(EXAMPLE)
  assert.deepEqual(errors, [])
  assert.deepEqual(items, [
    {
      ref: 'GEN-2',
      title: 'Ship dark mode',
      status: 'doing',
      priority: 'high',
      tags: ['ui'],
      links: ['https://github.com/acme/web/issues/42'],
      extra: 'due: 2026-12-20',
      description: 'Follow the system theme in every view.',
      notes: '',
      parent: null,
      done: null,
      created: null,
      key: 'GEN-2',
      depth: 0,
      start: 5,
      end: 7
    },
    {
      ref: 'GEN-5',
      title: 'Theme tokens',
      status: 'done',
      priority: null,
      tags: ['ui'],
      links: [],
      extra: '',
      description: '',
      notes: '',
      parent: 'GEN-2',
      done: null,
      created: null,
      key: 'GEN-5',
      depth: 1,
      start: 7,
      end: 8
    },
    {
      ref: 'GEN-7',
      title: 'Details drawer',
      status: 'review',
      priority: 'med',
      tags: [],
      links: [],
      extra: '',
      description: '',
      notes: '',
      parent: 'GEN-2',
      done: null,
      created: null,
      key: 'GEN-7',
      depth: 1,
      start: 8,
      end: 9
    },
    {
      ref: 'GEN-9',
      title: 'Rotate the deploy token',
      status: 'ready',
      priority: 'high',
      tags: ['security'],
      links: [],
      extra: '',
      description: '',
      notes: '',
      parent: null,
      done: null,
      created: null,
      key: 'GEN-9',
      depth: 0,
      start: 11,
      end: 12
    }
  ])
})

test('section names have aliases; other headings and items before any section', () => {
  const text = [
    '- [ ] Loose end',
    '## Someday',
    '- [ ] GEN-1 Learn the tools',
    '## In Progress',
    '- [ ] GEN-2 Fix login',
    '## Notes',
    'Plain text stays.',
    '- [ ] GEN-3 Still in progress',
    '## To do',
    '- [x] GEN-4 Done anyway @doing',
    '* [ ] GEN-8 Starred item',
    '## In review',
    '- [ ] GEN-5 Check copy',
    '## Shipped',
    '- [ ] GEN-6 Old work',
    '## WIP',
    '- [ ] GEN-7 Doing again'
  ].join('\n')
  assert.deepEqual(
    parseList(text).items.map((i) => [i.key, i.status]),
    [
      ['new-1', 'ready'],
      ['GEN-1', 'backlog'],
      ['GEN-2', 'doing'],
      ['GEN-3', 'doing'],
      ['GEN-4', 'done'],
      ['GEN-8', 'ready'],
      ['GEN-5', 'review'],
      ['GEN-6', 'done'],
      ['GEN-7', 'doing']
    ]
  )
})

test('items without an address get new-1, new-2 in file order; a bad item is reported', () => {
  const text = ['- [ ] Buy milk', '  - [ ] Oat milk +shop', '- [ ] GEN-3 Call sam', '- [ ]', '- [ ] Book flights', '- [ ] GEN-3 Call sam again'].join('\n')
  const { items, errors } = parseList(text)
  assert.deepEqual(
    items.map((i) => [i.key, i.title, i.parent]),
    [
      ['new-1', 'Buy milk', null],
      ['new-2', 'Oat milk +shop', null],
      ['GEN-3', 'Call sam', null],
      ['new-3', 'Book flights', null]
    ]
  )
  assert.deepEqual(errors, [
    { line: 4, level: 'error', error: 'the item has no title' },
    { line: 6, level: 'error', error: 'GEN-3 is listed twice', ref: 'GEN-3' }
  ])
})

const HINT = 'looks like a to-do but is not read; write `- [ ] ` (or `- [x] `) then the title'

const BROKEN = [
  ...HEAD,
  '## Ready',
  '- [] GEN-1 Empty box',
  '-[ ] GEN-2 No space',
  '- [ x] GEN-3 Spaced mark',
  '[ ] GEN-4 No bullet',
  '- [y] GEN-5 Other mark',
  '- [ ] GEN-6 Ship it !urgent @done',
  ' One space in',
  '- [ ] GEN-7 Ask sam @wip',
  '  - [] GEN-8 Broken sub-issue',
  '  - [ ] GEN-9 Good sub',
  '- [ ] GEN-7 Again',
  '- [ ] GEN-10',
  ' - [ ] GEN-11 One space in',
  '- [ ] Read [x](https://acme.dev) first',
  ''
].join('\n')

test('lines that look like to-dos but are malformed are errors with their line and address, and not items', () => {
  const { items, errors } = parseList(BROKEN)
  assert.deepEqual(errors, [
    { line: 6, level: 'error', error: HINT, ref: 'GEN-1' },
    { line: 7, level: 'error', error: HINT, ref: 'GEN-2' },
    { line: 8, level: 'error', error: HINT, ref: 'GEN-3' },
    { line: 9, level: 'error', error: HINT, ref: 'GEN-4' },
    { line: 10, level: 'error', error: HINT, ref: 'GEN-5' },
    { line: 11, level: 'warning', error: '`!urgent` is not a priority; priority is !high, !med or !low', ref: 'GEN-6' },
    { line: 11, level: 'warning', error: '`@done` is not a status; use [x] for done', ref: 'GEN-6' },
    { line: 12, level: 'warning', error: 'indented by 1 space, so not part of the item above; indent description lines by 2' },
    { line: 13, level: 'warning', error: '`@wip` is not a status; write @doing', ref: 'GEN-7' },
    { line: 14, level: 'error', error: HINT, ref: 'GEN-8' },
    { line: 16, level: 'error', error: 'GEN-7 is listed twice', ref: 'GEN-7' },
    { line: 17, level: 'error', error: 'the item has no title', ref: 'GEN-10' },
    { line: 18, level: 'error', error: 'indented by 1 space, so not read; start an item at the line start, or a sub-issue 2 spaces in', ref: 'GEN-11' }
  ])
  // Warnings are read: the words stay in the title.
  assert.deepEqual(
    items.map((i) => [i.key, i.title, i.status, i.parent]),
    [
      ['GEN-6', 'Ship it !urgent @done', 'ready', null],
      ['GEN-7', 'Ask sam @wip', 'ready', null],
      ['GEN-9', 'Good sub', 'ready', 'GEN-7'],
      ['new-1', 'Read [x](https://acme.dev) first', 'ready', null]
    ]
  )
  // Problem lines stay byte for byte when another item changes.
  const out = patchList(BROKEN, [{ kind: 'set', key: 'GEN-9', todo: { ...item(BROKEN, 'GEN-9'), title: 'Good sub-issue' } }])
  assert.equal(out, BROKEN.replace('  - [ ] GEN-9 Good sub\n', '  - [ ] GEN-9 Good sub-issue\n'))
})

test('a front matter without its closing line: one error for the file, no items', () => {
  assert.deepEqual(parseList('---\nkanso: list\n\n## Ready\n- [ ] GEN-1 Ship it\n'), {
    items: [],
    errors: [{ line: 1, level: 'error', error: 'the front matter is not closed; add a `---` line after `kanso: list`' }]
  })
})

const NOTED = [
  '## Doing',
  '- [ ] GEN-2 Ship dark mode created:2026-11-02',
  '  Follow the system theme.',
  '  Notes:',
  '  Tried prefers-color-scheme.',
  '',
  '  Safari needs a reload.',
  '  - [ ] GEN-5 Theme tokens',
  '    Notes:',
  '    Check contrast.',
  '- [ ] GEN-9 Rotate the deploy token',
  ''
].join('\n')

test('notes read, set and write under their own item', () => {
  const gen2 = item(NOTED, 'GEN-2')
  assert.equal(gen2.description, 'Follow the system theme.')
  assert.equal(gen2.notes, 'Tried prefers-color-scheme.\n\nSafari needs a reload.')
  assert.equal(item(NOTED, 'GEN-5').notes, 'Check contrast.')
  assert.equal(item(NOTED, 'GEN-9').notes, '')
  assert.equal(
    patchList(NOTED, [
      { kind: 'set', key: 'GEN-2', todo: gen2 },
      { kind: 'set', key: 'GEN-5', todo: item(NOTED, 'GEN-5') }
    ]),
    NOTED
  )
  // Another item changes: the notes stay where they are.
  const other = patchList(NOTED, [{ kind: 'set', key: 'GEN-9', todo: { ...item(NOTED, 'GEN-9'), title: 'Rotate the deploy key' } }])
  assert.equal(other, NOTED.replace('GEN-9 Rotate the deploy token', 'GEN-9 Rotate the deploy key'))
  assert.equal(item(other, 'GEN-2').notes, gen2.notes)
  assert.equal(item(other, 'GEN-9').notes, '')
  const lines = NOTED.split('\n')
  const set = patchList(NOTED, [{ kind: 'set', key: 'GEN-2', todo: { ...gen2, notes: 'Ship after the review.' } }])
  assert.deepEqual(set.split('\n'), [...lines.slice(0, 4), '  Ship after the review.', ...lines.slice(7)])
  assert.equal(item(set, 'GEN-5').notes, 'Check contrast.')
  const cleared = patchList(NOTED, [{ kind: 'set', key: 'GEN-2', todo: { ...gen2, notes: '' } }])
  assert.deepEqual(cleared.split('\n'), [...lines.slice(0, 3), ...lines.slice(7)])
  const added = patchList(NOTED, [{ kind: 'add', todo: todo({ ref: 'GEN-12', title: 'Write notes', notes: 'Ask sam first.' }) }])
  assert.deepEqual(added.split('\n'), ['## Ready', '- [ ] GEN-12 Write notes', '  Notes:', '  Ask sam first.', '', ...lines])
  assert.equal(item(added, 'GEN-12').notes, 'Ask sam first.')
})

test('done: is written on done and removed when reopened', () => {
  const text = ['## Ready', '- [ ] GEN-9 Rotate the deploy token', ''].join('\n')
  const done = patchList(text, [{ kind: 'set', key: 'GEN-9', todo: { ...item(text, 'GEN-9'), status: 'done', done: '2026-12-08' } }])
  assert.deepEqual(done.split('\n'), ['## Ready', '', '## Done', '- [x] GEN-9 Rotate the deploy token done:2026-12-08', ''])
  const read = item(done, 'GEN-9')
  assert.deepEqual([read.status, read.done, read.extra], ['done', '2026-12-08', ''])
  const reopened = patchList(done, [{ kind: 'set', key: 'GEN-9', todo: { ...read, status: 'ready' } }])
  assert.deepEqual(reopened.split('\n'), ['## Ready', '- [ ] GEN-9 Rotate the deploy token', '', '## Done', ''])
})

test('created: is kept only on a line that has it', () => {
  const gen2 = item(NOTED, 'GEN-2')
  assert.equal(gen2.created, '2026-11-02')
  const first = (out: string): string => out.split('\n')[1]
  assert.equal(patchList(NOTED, [{ kind: 'set', key: 'GEN-2', todo: { ...gen2, created: undefined } }]), NOTED)
  assert.equal(first(patchList(NOTED, [{ kind: 'set', key: 'GEN-2', todo: { ...gen2, created: '2026-11-03' } }])), '- [ ] GEN-2 Ship dark mode created:2026-11-03')
  assert.equal(first(patchList(NOTED, [{ kind: 'set', key: 'GEN-2', todo: { ...gen2, created: null } }])), '- [ ] GEN-2 Ship dark mode')
  // A line without it does not get one, nor does a new item.
  assert.equal(patchList(NOTED, [{ kind: 'set', key: 'GEN-9', todo: { ...item(NOTED, 'GEN-9'), created: '2026-12-01' } }]), NOTED)
  const added = patchList(NOTED, [{ kind: 'add', todo: todo({ ref: 'GEN-12', title: 'Write notes', created: '2026-12-01' }) }])
  assert.equal(added.split('\n')[1], '- [ ] GEN-12 Write notes')
  assert.equal(item(added, 'GEN-12').created, null)
})

test('an item as a single file carries its notes and the dates its line has', () => {
  const gen2 = parseTodoFile(listItemFile(item(NOTED, 'GEN-2')))
  assert.ok(typeof gen2 !== 'string', String(gen2))
  assert.deepEqual([gen2.notes, gen2.createdAt, gen2.doneAt], [item(NOTED, 'GEN-2').notes, Date.parse('2026-11-02'), null])
  const plain = listItemFile(item(NOTED, 'GEN-9'))
  assert.ok(!/^(created|completed):/m.test(plain), plain)
  const done = parseTodoFile(listItemFile(todo({ ref: 'GEN-9', title: 'Rotate', status: 'done', done: '2026-12-08' })))
  assert.ok(typeof done !== 'string', String(done))
  assert.deepEqual([done.status, done.doneAt], ['done', Date.parse('2026-12-08')])
})

test('an item as a single file reads back the same', () => {
  for (const key of ['GEN-2', 'GEN-5', 'GEN-7']) {
    const it = item(EXAMPLE, key)
    const text = listItemFile(it)
    assert.ok(!/^(id|created|updated|completed):/m.test(text))
    const back = parseTodoFile(text)
    assert.ok(typeof back !== 'string', String(back))
    assert.deepEqual(
      {
        ref: back.ref,
        title: back.title,
        status: back.status,
        priority: back.priority,
        tags: back.tags,
        links: back.links,
        extra: back.extra ?? '',
        description: back.description,
        notes: back.notes,
        parent: back.parent ?? null
      },
      {
        ref: it.ref,
        title: it.title,
        status: it.status,
        priority: it.priority,
        tags: it.tags,
        links: it.links,
        extra: it.extra,
        description: it.description,
        notes: it.notes,
        parent: it.parent
      }
    )
  }
})

test('set rewrites only that item; every other byte stays', () => {
  const same = patchList(EXAMPLE, [{ kind: 'set', key: 'GEN-2', todo: item(EXAMPLE, 'GEN-2') }])
  assert.equal(same, EXAMPLE)
  const crlf = EXAMPLE.replace(/\n/g, '\r\n')
  const out = patchList(crlf, [
    { kind: 'set', key: 'GEN-9', todo: { ...item(EXAMPLE, 'GEN-9'), title: 'Rotate the deploy key', description: 'Before\n---\nAfter' } },
    { kind: 'set', key: 'GEN-7', todo: { ...item(EXAMPLE, 'GEN-7'), status: 'doing' } }
  ])
  assert.equal(
    out,
    [
      ...HEAD,
      '## Doing',
      ...GEN2,
      GEN5,
      '  - [ ] GEN-7 Details drawer !med',
      '',
      '## Ready',
      '- [ ] GEN-9 Rotate the deploy key !high #security',
      '  Before',
      '  ***',
      '  After',
      ''
    ].join('\r\n')
  )
})

test('a status change moves the item to the end of its section, created in canonical order when missing', () => {
  const doing = patchList(EXAMPLE, [{ kind: 'set', key: 'GEN-9', todo: { ...item(EXAMPLE, 'GEN-9'), status: 'doing' } }])
  assert.deepEqual(doing.split('\n'), [...HEAD, '## Doing', ...GEN2, GEN5, GEN7, GEN9, '', '## Ready', ''])
  const backlog = patchList(EXAMPLE, [{ kind: 'set', key: 'GEN-2', todo: { ...item(EXAMPLE, 'GEN-2'), status: 'backlog' } }])
  assert.deepEqual(backlog.split('\n'), [...HEAD, '## Backlog', ...GEN2, GEN5, GEN7, '', '## Doing', '', '## Ready', GEN9, ''])
  const text = ['## Doing', '- [ ] GEN-2 Ship it', '  - [ ] GEN-3 Part one', ''].join('\n')
  assert.equal(
    patchList(text, [{ kind: 'set', key: 'GEN-2', todo: { ...item(text, 'GEN-2'), status: 'done' } }]),
    ['## Doing', '', '## Done', '- [x] GEN-2 Ship it', '  - [ ] GEN-3 Part one @doing', ''].join('\n')
  )
})

test('add appends to its section, or nests under its parent', () => {
  const out = patchList(EXAMPLE, [
    { kind: 'add', todo: todo({ ref: 'GEN-12', title: 'Write release notes', tags: ['docs'] }) },
    { kind: 'add', todo: todo({ ref: 'GEN-13', title: 'Contrast check', status: 'doing', parent: 'GEN-2' }) },
    { kind: 'add', todo: todo({ title: 'Ask sam', status: 'review', parent: 'GEN-40' }) }
  ])
  assert.deepEqual(out.split('\n'), [
    ...HEAD,
    '## Doing',
    ...GEN2,
    GEN5,
    GEN7,
    '  - [ ] GEN-13 Contrast check',
    '',
    '## Ready',
    GEN9,
    '- [ ] GEN-12 Write release notes #docs',
    '',
    '## Review',
    '- [ ] Ask sam ^GEN-40',
    ''
  ])
})

test('remove deletes the item; sub-issues of a removed parent become top-level items in their sections', () => {
  assert.deepEqual(patchList(EXAMPLE, [{ kind: 'remove', key: 'GEN-5' }]).split('\n'), [...HEAD, '## Doing', ...GEN2, GEN7, '', '## Ready', GEN9, ''])
  assert.deepEqual(patchList(EXAMPLE, [{ kind: 'remove', key: 'GEN-2' }]).split('\n'), [
    ...HEAD,
    '## Doing',
    '',
    '## Ready',
    GEN9,
    '',
    '## Review',
    '- [ ] GEN-7 Details drawer !med ^GEN-2',
    '',
    '## Done',
    '- [x] GEN-5 Theme tokens #ui ^GEN-2',
    ''
  ])
})

test('an item keeps its parent when the parent lives elsewhere', () => {
  const text = [...HEAD, '## Doing', '- [ ] KS-1 Lists', '  - [ ] KS-2 Parse', '  - [x] KS-3 Patch', '', '## Ready', '- [ ] KS-4 Docs', ''].join('\n')
  // KS-1 moved to its own file: its sub-issues still name it.
  const moved = patchList(text, [{ kind: 'remove', key: 'KS-1' }])
  assert.deepEqual(moved.split('\n'), [...HEAD, '## Doing', '- [ ] KS-2 Parse ^KS-1', '', '## Ready', '- [ ] KS-4 Docs', '', '## Done', '- [x] KS-3 Patch ^KS-1', ''])
  assert.deepEqual(
    parseList(moved).items.map((i) => [i.key, i.parent, i.depth]),
    [
      ['KS-2', 'KS-1', 0],
      ['KS-4', null, 0],
      ['KS-3', 'KS-1', 0]
    ]
  )
  // Kanso cleared the parent: the token goes.
  const cleared = patchList(moved, [{ kind: 'set', key: 'KS-2', todo: { ...item(moved, 'KS-2'), parent: null } }])
  assert.deepEqual(cleared.split('\n'), [...HEAD, '## Doing', '- [ ] KS-2 Parse', '', '## Ready', '- [ ] KS-4 Docs', '', '## Done', '- [x] KS-3 Patch ^KS-1', ''])
  // A parent not in this file is written as a token; a sub-issue given another parent leaves its nest.
  const elsewhere = patchList(EXAMPLE, [
    { kind: 'set', key: 'GEN-9', todo: { ...item(EXAMPLE, 'GEN-9'), parent: 'GEN-40' } },
    { kind: 'set', key: 'GEN-7', todo: { ...item(EXAMPLE, 'GEN-7'), parent: 'GEN-41' } }
  ])
  assert.deepEqual(elsewhere.split('\n'), [...HEAD, '## Doing', ...GEN2, GEN5, '', '## Ready', `${GEN9} ^GEN-40`, '', '## Review', '- [ ] GEN-7 Details drawer !med ^GEN-41', ''])
  assert.equal(item(elsewhere, 'GEN-7').parent, 'GEN-41')
  // Sub-issues nested under their parent never carry the token.
  const nested = patchList(EXAMPLE, [
    { kind: 'set', key: 'GEN-5', todo: { ...item(EXAMPLE, 'GEN-5'), title: 'Theme colors' } },
    { kind: 'add', todo: todo({ ref: 'GEN-13', title: 'Contrast check', status: 'doing', parent: 'GEN-2' }) }
  ])
  assert.deepEqual(nested.split('\n'), [...HEAD, '## Doing', ...GEN2, '  - [x] GEN-5 Theme colors #ui', GEN7, '  - [ ] GEN-13 Contrast check', '', '## Ready', GEN9, ''])
})

test('address inserts the ref after the checkbox and changes nothing else', () => {
  const text = ['## Ready', '- [ ]  Buy milk #home', '  - [ ] Oat milk', '- [ ] GEN-3 Call sam', ''].join('\n')
  assert.equal(
    patchList(text, [
      { kind: 'address', key: 'new-1', ref: 'GEN-20' },
      { kind: 'address', key: 'new-2', ref: 'GEN-21' },
      { kind: 'address', key: 'GEN-3', ref: 'GEN-22' }
    ]),
    ['## Ready', '- [ ]  GEN-20 Buy milk #home', '  - [ ] GEN-21 Oat milk', '- [ ] GEN-3 Call sam', ''].join('\n')
  )
})

test("itemHash changes only when the item's own lines change", () => {
  const edited = patchList(EXAMPLE, [{ kind: 'set', key: 'GEN-5', todo: { ...item(EXAMPLE, 'GEN-5'), title: 'Theme colors' } }])
  assert.notEqual(itemHash(edited, 'GEN-5'), itemHash(EXAMPLE, 'GEN-5'))
  for (const key of ['GEN-2', 'GEN-7', 'GEN-9']) assert.equal(itemHash(edited, key), itemHash(EXAMPLE, key))
  assert.equal(itemHash(EXAMPLE, 'GEN-99'), null)
})

test('a list item path splits back into its file and key', () => {
  assert.deepEqual(splitListPath(listPath('/repo/agent/todos/todo-list.md', 'GEN-4')), { file: '/repo/agent/todos/todo-list.md', key: 'GEN-4' })
  assert.deepEqual(splitListPath('/repo/a#b/todo-list.md#new-2'), { file: '/repo/a#b/todo-list.md', key: 'new-2' })
  assert.equal(splitListPath('/repo/agent/todos/GEN-4.md'), null)
})
