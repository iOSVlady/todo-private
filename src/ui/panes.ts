// The panel shows two panes with their own back/forward: the to-dos on top, the notes below.

export type Pane = 'todos' | 'notes'

/** Swipes and mouse buttons act on the pane under the pointer; keys on the pane holding focus; failing those, the pane last used. */
export function navPane(input: 'swipe' | 'button' | 'key', where: { pointer: Pane | null; focus: Pane | null; last: Pane }): Pane {
  if (input !== 'key' && where.pointer) return where.pointer
  return where.focus ?? where.last
}
