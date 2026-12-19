import { assert, test } from 'orca/testing'
import { makeNote, updateNote } from '../notes'
import { noteMetaHtml, notesHeadHtml, notesListHtml, noteViewHtml, undoHtml } from './notes-view'

const HOUR = 3_600_000

test('notes are bars with created and edited dates; the note just left stays highlighted; titles are escaped', () => {
  const a = makeNote({ body: '# <b>A</b>' }, 'a', 0)
  const b = updateNote(makeNote({ body: 'B', source: 'b.md' }, 'b', 0), { body: 'B2' }, HOUR)
  const html = notesListHtml([a, b], 'b', 3 * HOUR)
  assert.match(html, /<button class="note-row" type="button" data-note-action="open" data-id="a"><span class="note-row-title">&lt;b&gt;A&lt;\/b&gt;<\/span><span class="note-meta" title="Created [^"]+">Created [^<·]+<\/span><\/button>/)
  assert.match(html, /<button class="note-row is-on"[^>]*data-id="b" title="b.md">[^]*>Created [^<·]+ · Edited 2h ago<\/span>/)
  assert.match(noteMetaHtml(b, 3 * HOUR), /title="Created [^"]+&#10;Edited [^"]+"|title="Created [^"]+\nEdited [^"]+"/, 'exact times on hover')
  assert.match(notesListHtml([], null, 0), /notes-empty[^]*data-note-action="new"/)
  assert.match(notesHeadHtml(3, true), /aria-expanded="false" title="Show notes"[\s\S]*notes-count">3</)
  assert.match(notesHeadHtml(0, false), /aria-expanded="true" title="Hide notes"[\s\S]*notes-count" hidden>0</, 'the count is kept, hidden, to update in place')
})

test('an open note: back to the notes, Copy and Delete as labelled buttons, its dates, then the markdown', () => {
  const html = noteViewHtml(makeNote({ body: '# T\n```js\nx\n```', source: 'n.md' }, 'a', 1), 1)
  assert.match(html, /^<article class="note-view notes-page" data-id="a"><div class="note-nav"><button class="back" type="button" data-note-action="back"[^>]*><svg[^]*<\/svg>Notes<\/button>/)
  assert.match(html, /data-note-action="copy"[^>]*><svg[^]*<\/svg><span>Copy<\/span>/)
  assert.match(html, /data-note-action="delete"[^>]*><svg[^]*<\/svg><span>Delete<\/span>/)
  assert.match(html, /<p class="note-dates"><span class="note-meta"[^>]*>Created [^<]+<\/span> · <span class="note-source">n.md<\/span><\/p>/)
  assert.match(html, /data-note-action="edit"/)
  assert.match(html, /data-note-action="copy-code"/)
  assert.match(noteViewHtml(makeNote({ body: ' ' }, 'b', 1), 1), /md-empty note-md/)
  assert.match(undoHtml(), /Note deleted<\/span><button type="button" data-note-action="undo">Undo/)
})
