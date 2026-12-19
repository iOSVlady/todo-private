import { assert, test } from 'orca/testing'
import { clampSplit, isMarkdownFile, makeNote, parseNotes, parseNotesUi, titleOf, updateNote } from './notes'

test('a title comes from the first heading, else the first line, without marks', () => {
  assert.equal(titleOf('intro line\n\n## Release **plan**'), 'Release plan')
  assert.equal(titleOf('\n- [ ] Buy `milk` [here](https://x.dev)\nmore'), 'Buy milk here')
  assert.equal(titleOf('```\n# not a heading\n```'), 'Untitled')
  assert.equal(titleOf(''), 'Untitled')
  assert.ok(titleOf('x'.repeat(400)).length <= 120)
})

test('a derived title follows the body; a title set by hand stays', () => {
  const note = makeNote({ body: '# One' }, 'a', 1)
  assert.deepEqual(note, { id: 'a', title: 'One', body: '# One', source: null, createdAt: 1, updatedAt: 1 })
  assert.equal(updateNote(note, { body: '# Two' }, 2).title, 'Two')
  const named = makeNote({ title: ' Mine ', body: '# One', source: ' a.md ' }, 'b', 1)
  assert.equal(named.source, 'a.md')
  assert.equal(updateNote(named, { body: '# Two' }, 2).title, 'Mine')
  assert.equal(updateNote(named, { title: '' }, 2).title, 'One', 'an empty title goes back to the derived one')
})

test('stored notes and pane prefs are read defensively', () => {
  assert.deepEqual(parseNotes([{ id: 1 }, null, makeNote({ body: 'x' }, 'a', 1)]).map((n) => n.id), ['a'])
  assert.deepEqual(parseNotes('nope'), [])
  assert.deepEqual(parseNotesUi(null), { split: 0.5, collapsed: false, selected: null })
  assert.equal(parseNotesUi({ split: 3 }).split, 0.85)
  assert.equal(clampSplit(0), 0.15)
})

test('only markdown files open as notes', () => {
  assert.ok(isMarkdownFile('README.md', ''))
  assert.ok(isMarkdownFile('notes.MARKDOWN', ''))
  assert.ok(isMarkdownFile('clip', 'text/markdown'))
  assert.ok(!isMarkdownFile('photo.png', 'image/png'))
  assert.ok(!isMarkdownFile('data.json', 'text/plain'))
})
