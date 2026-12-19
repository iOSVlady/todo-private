// A two-finger horizontal swipe, read from wheel events: it tracks while the fingers move and is decided once they lift.

export type Direction = 'back' | 'forward'

/** Chrome goes back on a swipe that scrolls left past the start: deltaX < 0, fingers moving right with natural scrolling. Flip to 1 to swap. */
export const SWIPE_BACK_SIGN = -1
export const SWIPE_THRESHOLD = 120
/** Movement before the gesture's axis is decided. */
const AXIS_PX = 8
/** After the fingers lift, macOS sends momentum events shrinking by a near-constant ratio; this many such steps in a row mean a lift. */
const DECAY_STEPS = 4
const DECAY_RATIO = 0.96
const RATIO_SPREAD = 0.12

/**
 * `open` until the axis shows; `ignore` for vertical swipes and ones that scroll something;
 * `track` while the fingers move; `lifted` once momentum shows the fingers are off (the rest of the gesture is ignored).
 */
export type Swipe = { phase: 'open' | 'ignore' | 'track' | 'lifted'; x: number; y: number; run: number[] }

export const startSwipe = (): Swipe => ({ phase: 'open', x: 0, y: 0, run: [] })

/** Whether `run` and then `dx` shrink steadily, by about the same ratio each step. */
function decays(run: number[], dx: number): boolean {
  const last = run[run.length - 1]
  if (last === undefined || Math.sign(dx) !== Math.sign(last) || Math.abs(dx) > Math.abs(last) * DECAY_RATIO) return false
  const ratios = [...run.slice(1), dx].map((d, i) => Math.abs(d) / Math.abs(run[i]))
  return Math.max(...ratios) - Math.min(...ratios) <= RATIO_SPREAD
}

/** One wheel event; `scrolls(sign)` tells whether something under the pointer can still scroll that way, which then gets the swipe. */
export function swipeWheel(s: Swipe, dx: number, dy: number, scrolls: (sign: number) => boolean): Swipe {
  if (s.phase === 'ignore' || s.phase === 'lifted') return s
  if (s.phase === 'open') {
    const x = s.x + dx
    const y = s.y + dy
    if (Math.max(Math.abs(x), Math.abs(y)) < AXIS_PX) return { ...s, x, y }
    const phase = Math.abs(y) >= Math.abs(x) || scrolls(Math.sign(x)) ? 'ignore' : 'track'
    return { phase, x, y, run: [] }
  }
  // An empty event ends the scroll in some browsers.
  if (dx === 0 && dy === 0) return { ...s, phase: 'lifted' }
  if (Math.abs(dx) <= Math.abs(dy)) return s
  const run = decays(s.run, dx) ? [...s.run, dx] : [dx]
  if (run.length <= DECAY_STEPS) return { ...s, x: s.x + dx, run }
  // Momentum is not the fingers: undo what it added, keeping the run's first event.
  const momentum = run.slice(1, -1).reduce((sum, d) => sum + d, 0)
  return { ...s, phase: 'lifted', x: s.x - momentum, run }
}

export const swipeDirection = (s: Swipe): Direction => (Math.sign(s.x) === SWIPE_BACK_SIGN ? 'back' : 'forward')
export const swipeProgress = (s: Swipe): number => Math.min(1, Math.abs(s.x) / SWIPE_THRESHOLD)
/** Where the gesture goes if the fingers lift now; null cancels. */
export const swipeArmed = (s: Swipe): Direction | null =>
  s.phase !== 'ignore' && Math.abs(s.x) >= SWIPE_THRESHOLD ? swipeDirection(s) : null
