import { assert, test } from 'orca/testing'
import { startSwipe, swipeArmed, swipeDirection, swipeProgress, swipeWheel, SWIPE_BACK_SIGN, type Swipe } from './swipe'

const free = (_sign: number): boolean => false
const feed = (s: Swipe, deltas: number[], scrolls = free): Swipe => deltas.reduce((acc, dx) => swipeWheel(acc, dx, 0, scrolls), s)
/** Finger movement: uneven, never a steady decay. */
const fingers = (dx: number, n: number): number[] => Array.from({ length: n }, (_, i) => dx * (i % 2 ? 1.1 : 0.9))
const back = SWIPE_BACK_SIGN

test('arms past the threshold and disarms when the fingers move back', () => {
  let s = feed(startSwipe(), fingers(10 * back, 8))
  assert.equal(s.phase, 'track')
  assert.equal(swipeArmed(s), null)
  assert.ok(swipeProgress(s) > 0.5 && swipeProgress(s) < 1)
  s = feed(s, fingers(10 * back, 6))
  assert.equal(swipeArmed(s), 'back')
  assert.equal(swipeProgress(s), 1)
  s = feed(s, fingers(-10 * back, 4))
  assert.equal(s.phase, 'track')
  assert.equal(swipeArmed(s), null)
  s = feed(s, fingers(-10 * back, 30))
  assert.equal(swipeDirection(s), 'forward')
  assert.equal(swipeArmed(s), 'forward')
})

test('a hold past the threshold stays armed and undecided', () => {
  const s = feed(startSwipe(), fingers(12 * back, 14))
  assert.equal(s.phase, 'track')
  assert.equal(swipeArmed(s), 'back')
})

test('momentum after the lift ends the gesture without counting', () => {
  const armed = feed(startSwipe(), fingers(12 * back, 12))
  // A flick: the last finger event, then momentum shrinking by ~0.9.
  let s = feed(armed, [20 * back])
  const lastFinger = s.x
  for (let d = 18; d > 1 && s.phase === 'track'; d *= 0.9) s = swipeWheel(s, d * back, 0, free)
  assert.equal(s.phase, 'lifted')
  assert.ok(Math.abs(s.x - lastFinger) < 1e-9)
  assert.equal(swipeArmed(s), 'back')
  // The rest of the momentum changes nothing.
  assert.equal(feed(s, [30 * back, 2 * back]), s)
})

test('lifting below the threshold cancels', () => {
  let s = feed(startSwipe(), fingers(5 * back, 6))
  for (let d = 10; d > 1 && s.phase === 'track'; d *= 0.9) s = swipeWheel(s, d * back, 0, free)
  assert.equal(s.phase, 'lifted')
  assert.equal(swipeArmed(s), null)
})

test('slowing fingers are not momentum unless the decay is steady', () => {
  // Shrinking, but by uneven ratios.
  const s = feed(startSwipe(), [12, 12, 10, 6, 5.5, 2.5, 2.2, 1].map((d) => d * back))
  assert.equal(s.phase, 'track')
})

test('an empty event ends the gesture', () => {
  const s = swipeWheel(feed(startSwipe(), fingers(15 * back, 10)), 0, 0, free)
  assert.equal(s.phase, 'lifted')
  assert.equal(swipeArmed(s), 'back')
})

test('vertical swipes and ones that scroll something are ignored', () => {
  const vertical = [1, 1, 1].reduce((acc) => swipeWheel(acc, 2 * back, 10, free), startSwipe())
  assert.equal(vertical.phase, 'ignore')
  assert.equal(swipeArmed(feed(vertical, fingers(20 * back, 20))), null)
  const asked: number[] = []
  const scrolled = feed(startSwipe(), fingers(20 * back, 20), (sign) => {
    asked.push(sign)
    return true
  })
  assert.equal(scrolled.phase, 'ignore')
  assert.deepEqual(asked, [back])
  assert.equal(swipeArmed(scrolled), null)
})

test('vertical deltas inside a horizontal swipe do not count', () => {
  const s = feed(startSwipe(), fingers(10 * back, 4))
  const x = s.x
  assert.equal(swipeWheel(s, 5 * back, 20, free).x, x)
})
