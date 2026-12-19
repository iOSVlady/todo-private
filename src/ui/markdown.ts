// A small, safe markdown renderer: text is escaped first; links allow only http(s) and mailto.
import { CHECK_LINE, type TextField } from '../model'
import { esc, unesc } from './html'
import { describeLink } from './links'

export { esc }

const CHECK_ICON = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.6 6.3 5 8.6l4.4-5"/></svg>'

const LINK = /\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)|(https?:\/\/[^\s<]+)/g

export function inline(text: string): string {
  return text
    .split(/(`[^`]+`)/)
    .map((part) => {
      if (/^`[^`]+`$/.test(part)) return `<code>${esc(part.slice(1, -1))}</code>`
      // Set links aside so `_` or `*` in a URL is not read as emphasis.
      const anchors: string[] = []
      const keep = (html: string): string => `\u0000${anchors.push(html) - 1}\u0000`
      return esc(part)
        .replace(LINK, (_match, label: string | undefined, href: string | undefined, bare: string | undefined) => {
          if (label && href) return keep(`<a href="${href}" data-action="link" data-href="${href}">${label}</a>`)
          const url = (bare ?? '').replace(/[.,;:!?)\]]+$/, '')
          const tail = (bare ?? '').slice(url.length)
          const name = esc(describeLink(unesc(url)).label)
          return keep(`<a href="${url}" data-action="link" data-href="${url}" title="${url}">${name}</a>`) + tail
        })
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/(^|[^*\w])\*([^*\s][^*]*)\*(?!\w)/g, '$1<em>$2</em>')
        .replace(/(^|[^_\w])_([^_\s][^_]*)_(?!\w)/g, '$1<em>$2</em>')
        .replace(/~~([^~]+)~~/g, '<del>$1</del>')
        .replace(/\u0000(\d+)\u0000/g, (_match, index: string) => anchors[Number(index)])
    })
    .join('')
}

const depth = (indent: string): number => Math.min(3, Math.floor(indent.replace(/\t/g, '  ').length / 2))

const COPY_ICON =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 3.5v-.5a1 1 0 0 0-1-1H3a1 1 0 0 0-1 1v6.5a1 1 0 0 0 1 1h.5"/></svg>'

const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/

const cells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, '|'))

/** Each block carries `data-line`, the source line a click puts the caret on. Notes (`field` 'note') get a copy button per code block. */
export function renderMarkdown(markdown: string, field: TextField | 'note'): string {
  const out: string[] = []
  const lines = markdown.split('\n')
  let list: 'ul' | 'ol' | null = null
  let paragraph: string[] = []
  let paragraphEnd = 0
  let quote: string[] = []
  let quoteEnd = 0
  let fence: { lang: string; lines: string[]; indent: number; nested: boolean } | null = null
  let table: { aligns: string[]; rows: string[] } | null = null
  let checkIndex = -1

  const closeParagraph = (): void => {
    if (paragraph.length) out.push(`<p data-line="${paragraphEnd}">${paragraph.join('<br>')}</p>`)
    paragraph = []
  }
  const closeQuote = (): void => {
    if (quote.length) out.push(`<blockquote data-line="${quoteEnd}">${quote.join('<br>')}</blockquote>`)
    quote = []
  }
  const closeList = (): void => {
    if (list) out.push(`</${list}>`)
    list = null
  }
  const closeTable = (): void => {
    if (table) out.push(`<div class="md-table"><table>${table.rows.join('')}</tbody></table></div>`)
    table = null
  }
  const closeBlocks = (): void => {
    closeParagraph()
    closeQuote()
    closeList()
    closeTable()
  }
  const openList = (kind: 'ul' | 'ol', start = 1): void => {
    closeParagraph()
    closeQuote()
    if (list === kind) return
    closeList()
    out.push(`<${kind} class="md-list"${start !== 1 ? ` start="${start}"` : ''}>`)
    list = kind
  }
  const row = (line: string, i: number, tag: 'th' | 'td', aligns: string[]): string =>
    `<tr data-line="${i}">${cells(line)
      .map((c, k) => `<${tag}${aligns[k] ? ` class="${aligns[k]}"` : ''}>${inline(c)}</${tag}>`)
      .join('')}</tr>`
  const fenced = (block: { lang: string; lines: string[]; nested: boolean }, end: number): string => {
    const pre = `<pre data-line="${end}"><code>${esc(block.lines.join('\n'))}</code></pre>`
    const lang = block.lang ? `<span class="md-lang">${esc(block.lang)}</span>` : ''
    const html =
      field === 'note'
        ? `<div class="md-code"><span class="md-code-bar">${lang}<button class="md-copy" type="button" data-note-action="copy-code" title="Copy code" aria-label="Copy code">${COPY_ICON}</button></span>${pre}</div>`
        : pre
    return block.nested ? `<li class="md-nested">${html}</li>` : html
  }

  let skip = -1
  lines.forEach((line, i) => {
    if (i === skip) return
    const isCheck = CHECK_LINE.test(line)
    if (isCheck) checkIndex++
    if (fence) {
      if (/^\s*```/.test(line)) {
        out.push(fenced(fence, i - 1))
        fence = null
      } else {
        const { indent } = fence
        fence.lines.push(line.replace(/^[ \t]+/, (ws) => ws.slice(indent)))
      }
      return
    }
    const open = /^([ \t]*)```\s*([\w+#.-]*)/.exec(line)
    if (open) {
      // An indented fence right under a list item stays in the list; its lines drop the item's indentation, up to the opener's.
      const nested = list !== null && open[1].length > 0
      if (!nested) closeBlocks()
      fence = { lang: open[2], lines: [], indent: open[1].length, nested }
      return
    }
    if (table) {
      if (line.includes('|') && line.trim()) {
        table.rows.push(row(line, i, 'td', table.aligns))
        return
      }
      closeTable()
    }
    if (line.includes('|') && TABLE_RULE.test(lines[i + 1] ?? '') && lines[i + 1].includes('|')) {
      closeBlocks()
      const aligns = cells(lines[i + 1]).map((c) =>
        c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : ''
      )
      table = { aligns, rows: [`<thead>${row(line, i, 'th', aligns)}</thead><tbody>`] }
      skip = i + 1
      return
    }
    const task = /^(\s*)[-*+]\s+\[( |x|X)\]\s?(.*)$/.exec(line)
    if (isCheck && task) {
      openList('ul')
      const done = task[2] !== ' '
      out.push(
        `<li class="md-task d${depth(task[1])}${done ? ' is-done' : ''}" data-line="${i}"><button class="check sm" type="button" role="checkbox" aria-checked="${done}" aria-label="${esc(task[3] || 'Checklist item')}" data-action="check-item" data-field="${field}" data-index="${checkIndex}">${CHECK_ICON}</button><span>${inline(task[3])}</span></li>`
      )
      return
    }
    const bullet = /^(\s*)[-*+]\s+(.*)$/.exec(line)
    if (bullet) {
      openList('ul')
      out.push(`<li class="d${depth(bullet[1])}" data-line="${i}">${inline(bullet[2])}</li>`)
      return
    }
    const ordered = /^(\s*)(\d+)[.)]\s+(.*)$/.exec(line)
    if (ordered) {
      openList('ol', Number(ordered[2]))
      out.push(`<li class="d${depth(ordered[1])}" data-line="${i}">${inline(ordered[3])}</li>`)
      return
    }
    closeList()
    const quoted = /^\s*>\s?(.*)$/.exec(line)
    if (quoted) {
      closeParagraph()
      quote.push(inline(quoted[1]))
      quoteEnd = i
      return
    }
    closeQuote()
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      closeParagraph()
      out.push(`<p class="md-h md-h${Math.min(3, heading[1].length)}" data-line="${i}">${inline(heading[2].replace(/\s+#+\s*$/, ''))}</p>`)
      return
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      closeParagraph()
      out.push(`<hr data-line="${i}">`)
      return
    }
    if (!line.trim()) {
      closeParagraph()
      return
    }
    paragraph.push(inline(line))
    paragraphEnd = i
  })
  if (fence) out.push(fenced(fence, lines.length - 1))
  closeBlocks()
  return out.join('')
}

export function lineEndOffset(text: string, line: number): number {
  const lines = text.split('\n')
  if (!Number.isInteger(line) || line < 0 || line >= lines.length) return text.length
  return lines.slice(0, line + 1).join('\n').length
}

/** What Enter inserts after `line`: the next list marker, `''` to end an empty item, or null. */
export function continueList(line: string): string | null {
  const task = /^(\s*)([-*+])\s+\[[ xX]\]\s*(.*)$/.exec(line)
  if (task) return task[3] ? `${task[1]}${task[2]} [ ] ` : ''
  const bullet = /^(\s*)([-*+])\s+(.*)$/.exec(line)
  if (bullet) return bullet[3] ? `${bullet[1]}${bullet[2]} ` : ''
  const ordered = /^(\s*)(\d+)([.)])\s+(.*)$/.exec(line)
  if (ordered) return ordered[4] ? `${ordered[1]}${Number(ordered[2]) + 1}${ordered[3]} ` : ''
  return null
}
