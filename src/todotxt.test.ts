import { assert, test } from 'orca/testing'
import { kebabName, parseTodoTxt } from './todotxt'

const day = (s: string): number => Date.parse(s)

test('the three sample lines map to the fields their files hold', () => {
  const text = '(A) 2024-03-01 Call bank about card +finance @phone due:2024-03-05\nx 2024-03-04 2024-03-01 Renew domain +web\nBuy printer ink\n'
  assert.deepEqual(parseTodoTxt(text), [
    {
      title: 'Call bank about card',
      status: 'ready',
      priority: 'high',
      tags: ['finance', 'phone'],
      links: [],
      createdAt: day('2024-03-01'),
      doneAt: null,
      extra: 'due: 2024-03-05'
    },
    { title: 'Renew domain', status: 'done', priority: null, tags: ['web'], links: [], createdAt: day('2024-03-01'), doneAt: day('2024-03-04') },
    { title: 'Buy printer ink', status: 'ready', priority: null, tags: [], links: [], createdAt: 0, doneAt: null }
  ])
  assert.deepEqual(['Call bank about card', 'Renew domain', 'Buy printer ink'].map(kebabName), ['call-bank-about-card', 'renew-domain', 'buy-printer-ink'])
})

test('priorities A, B, C and Z', () => {
  assert.deepEqual(parseTodoTxt('(A) a\n(B) b\n(C) c\n(Z) z\nno').map((t) => t.priority), ['high', 'med', 'low', 'low', null])
})

test('x with and without dates', () => {
  const [both, one, none] = parseTodoTxt('x 2024-03-04 2024-03-01 Both\nx 2024-03-04 One\nx None')
  assert.deepEqual([both.status, both.doneAt, both.createdAt, both.title], ['done', day('2024-03-04'), day('2024-03-01'), 'Both'])
  assert.deepEqual([one.doneAt, one.createdAt, one.title], [day('2024-03-04'), 0, 'One'])
  assert.deepEqual([none.status, none.doneAt, none.title], ['done', null, 'None'])
})

test('URLs become links, not title words or keys; empty lines are skipped', () => {
  const tasks = parseTodoTxt('\n  \nRead https://acme.test/spec?a=1 notes:x\r\n\n')
  assert.equal(tasks.length, 1)
  assert.deepEqual([tasks[0].title, tasks[0].links, tasks[0].extra], ['Read', ['https://acme.test/spec?a=1'], 'notes: x'])
})
