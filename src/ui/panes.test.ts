import { assert, test } from 'orca/testing'
import { navPane } from './panes'

test('a swipe or a mouse button drives the pane under the pointer', () => {
  assert.equal(navPane('swipe', { pointer: 'notes', focus: 'todos', last: 'todos' }), 'notes')
  assert.equal(navPane('swipe', { pointer: 'todos', focus: 'notes', last: 'notes' }), 'todos')
  assert.equal(navPane('button', { pointer: 'notes', focus: null, last: 'todos' }), 'notes')
  assert.equal(navPane('button', { pointer: null, focus: null, last: 'notes' }), 'notes', 'outside both panes: the last one used')
})

test('keys drive the pane with focus, else the one last used', () => {
  assert.equal(navPane('key', { pointer: 'todos', focus: 'notes', last: 'todos' }), 'notes')
  assert.equal(navPane('key', { pointer: 'notes', focus: null, last: 'todos' }), 'todos', 'the pointer alone does not take keys')
  assert.equal(navPane('key', { pointer: null, focus: null, last: 'notes' }), 'notes')
})
