import { assert, test } from 'orca/testing'
import { back, canBack, canForward, current, currentId, forward, LIST, previous, prune, push, startHistory, type Entry } from './history'

const details = (id: string): Entry => ({ kind: 'details', id })

test('starts on the list with nowhere to go', () => {
  const h = startHistory()
  assert.equal(currentId(h), null)
  assert.equal(canBack(h), false)
  assert.equal(canForward(h), false)
  assert.equal(back(h), h)
  assert.equal(forward(h), h)
})

test('back and forward move through pushed views', () => {
  const h = push(push(startHistory(), details('a')), details('b'))
  assert.equal(currentId(h), 'b')
  assert.deepEqual(previous(h), details('a'))
  const a = back(h)
  assert.equal(currentId(a), 'a')
  assert.equal(canForward(a), true)
  assert.equal(currentId(back(a)), null)
  assert.equal(canBack(back(a)), false)
  assert.equal(currentId(forward(a)), 'b')
  assert.equal(canForward(forward(a)), false)
})

test('push drops the forward tail and ignores the shown view', () => {
  const h = push(startHistory(), details('a'))
  assert.equal(push(h, details('a')), h)
  const branched = push(back(h), details('b'))
  assert.deepEqual(branched.entries, [LIST, details('b')])
  assert.equal(canForward(branched), false)
  const listed = back(h)
  assert.equal(push(listed, LIST), listed)
})

test('prune skips deleted to-dos and merges the repeats left', () => {
  // list, a, list, b, list — at b.
  let h = startHistory()
  for (const e of [details('a'), LIST, details('b'), LIST]) h = push(h, e)
  h = back(h)
  assert.equal(prune(h, () => true), h)
  const noB = prune(h, (id) => id !== 'b')
  assert.deepEqual(noB.entries, [LIST, details('a'), LIST])
  assert.equal(noB.index, 2)
  const noA = prune(h, (id) => id !== 'a')
  assert.deepEqual(noA.entries, [LIST, details('b'), LIST])
  assert.equal(currentId(noA), 'b')
  const none = prune(h, () => false)
  assert.deepEqual(none.entries, [LIST])
  assert.equal(none.index, 0)
})

test('a deleted current view falls back to the one before it', () => {
  const h = push(push(startHistory(), details('a')), details('b'))
  const pruned = prune(h, (id) => id !== 'b')
  assert.equal(currentId(pruned), 'a')
  assert.equal(canForward(pruned), false)
  const earlier = prune(back(h), (id) => id !== 'a')
  assert.equal(currentId(earlier), null)
  assert.equal(currentId(forward(earlier)), 'b')
})

test('settings and projects are pages in the history: back and forward reach them, prune keeps them', () => {
  const settings: Entry = { kind: 'settings' }
  const projects: Entry = { kind: 'projects' }
  const h = push(push(push(startHistory(), settings), projects), details('a'))
  const atProjects = back(h)
  assert.equal(push(atProjects, projects), atProjects, 'already shown')
  assert.deepEqual(current(atProjects), projects)
  assert.deepEqual(previous(atProjects), settings)
  assert.equal(currentId(atProjects), null)
  assert.deepEqual(prune(h, () => false).entries, [LIST, settings, projects])
})
