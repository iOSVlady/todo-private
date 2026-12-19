// Region repaints that keep menus alive, so an open list never blinks or replays its entrance.

const reduced = matchMedia('(prefers-reduced-motion: reduce)')

type Frame = { opacity: string | number; transform?: string }

const hidden = (): Frame => (reduced.matches ? { opacity: 0 } : { opacity: 0, transform: 'translateY(-4px) scale(0.97)' })

/** Eases `list` from where it is now (or `from`) to `to`, replacing any motion under way. */
function ease(list: HTMLElement, to: Frame, duration: number, easing: string, from?: Frame): Animation {
  const style = getComputedStyle(list)
  const start = from ?? { opacity: style.opacity, transform: style.transform }
  for (const running of list.getAnimations()) running.cancel()
  return list.animate([start, to], { duration: reduced.matches ? 80 : duration, easing, fill: 'both' })
}

function enter(list: HTMLElement, from?: Frame): void {
  const to = reduced.matches ? { opacity: 1 } : { opacity: 1, transform: 'none' }
  ease(list, to, 140, 'cubic-bezier(0.2, 0.8, 0.2, 1)', from).finished.then((a) => a.cancel(), () => {})
}

/** Fades out untouchable, then goes. */
function leave(list: HTMLElement): void {
  list.classList.add('is-closing')
  list.inert = true
  ease(list, hidden(), 100, 'ease-in').finished.then(() => list.remove(), () => {})
}

function syncAttributes(node: Element, next: Element): void {
  for (const { name } of [...node.attributes]) if (!next.hasAttribute(name)) node.removeAttribute(name)
  for (const { name, value } of next.attributes) if (node.getAttribute(name) !== value) node.setAttribute(name, value)
}

/** Brings `node` in line with `next` in place, so its elements keep their state and transitions. */
function morph(node: Element, next: Element): void {
  syncAttributes(node, next)
  const have = [...node.childNodes]
  const want = [...next.childNodes]
  want.forEach((child, i) => {
    const cur = have[i]
    if (!cur) node.append(child)
    else if (cur.nodeName !== child.nodeName) node.replaceChild(child, cur)
    else if (cur instanceof Element) morph(cur, child as Element)
    else if (cur.nodeValue !== child.nodeValue) cur.nodeValue = child.nodeValue
  })
  for (const extra of have.slice(want.length)) extra.remove()
}

/** Sets `el` to `html` by changing its nodes in place, so their CSS transitions run; for regions without menus. */
export function morphTo(el: HTMLElement, html: string): void {
  const next = el.cloneNode(false) as HTMLElement
  next.innerHTML = html
  morph(el, next)
}

/** `lists`: the host's own lists, open or closing; `next`: the list it should show, if any. */
function syncList(host: Element, lists: HTMLElement[], next: HTMLElement | null): void {
  const open = lists.find((l) => !l.classList.contains('is-closing'))
  // Reopened while closing: turns back from where it is.
  const back = open ? undefined : lists.find((l) => l.classList.contains('is-closing'))
  const list = open ?? back
  if (!next) {
    if (open) leave(open)
  } else if (list) {
    morph(list, next)
    next.remove()
    if (back) enter(back)
  } else if (next.parentNode !== host) host.append(next)
}

function move(node: Element, before: Element): void {
  const parent = before.parentNode as (ParentNode & Node & { moveBefore?: (node: Node, child: Node | null) => void }) | null
  if (!parent) return
  // moveBefore keeps focus and running transitions; insertBefore resets them.
  if (parent.moveBefore) parent.moveBefore(node, before)
  else parent.insertBefore(node, before)
}

const ownLists = (host: Element): HTMLElement[] => [...host.children].filter((c): c is HTMLElement => c.matches('.menu-list'))

/** Sets `el` to `html`; menus present before and after keep their elements, and lists ease in and out. */
export function repaint(el: HTMLElement, html: string): void {
  const menus = [...el.querySelectorAll<HTMLElement>('.menu[data-menu]')]
  // Lists with no trigger of their own (project suggestions) belong to the region.
  const bare = ownLists(el)
  const old = [...el.childNodes]
  const parsed = document.createElement('template')
  parsed.innerHTML = html
  const lists = [...parsed.content.querySelectorAll<HTMLElement>('.menu-list')]
  const nextMenus = new Map([...parsed.content.querySelectorAll<HTMLElement>('.menu[data-menu]')].map((m) => [m.dataset.menu, m]))
  const nextBare = [...parsed.content.children].find((c): c is HTMLElement => c.matches('.menu-list')) ?? null
  el.append(parsed.content)
  const kept = new Set<Node>(bare)
  for (const menu of menus) {
    const next = nextMenus.get(menu.dataset.menu)
    if (!next) continue
    move(menu, next)
    syncAttributes(menu, next)
    const button = menu.querySelector(':scope > .menu-button')
    const nextButton = next.querySelector(':scope > .menu-button')
    if (button && nextButton) morph(button, nextButton)
    syncList(menu, ownLists(menu), next.querySelector<HTMLElement>(':scope > .menu-list'))
    next.remove()
    kept.add(menu)
  }
  for (const node of old) if (!kept.has(node)) node.remove()
  syncList(el, bare, nextBare)
  // Lists still standing in the new markup are fresh opens.
  for (const list of lists) if (list.isConnected) enter(list, hidden())
}
