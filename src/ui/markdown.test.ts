import { assert, test } from 'orca/testing'
import { checklist, toggleChecklistItem } from '../model'
import { continueList, inline, lineEndOffset, renderMarkdown } from './markdown'

test('checklist ticks carry the same index the model toggles, even past code blocks', () => {
  const md = '# Plan\n- [ ] one\n```\n- [ ] in code\n```\n- [x] two'
  const html = renderMarkdown(md, 'notes')
  const indexes = [...html.matchAll(/data-index="(\d+)"/g)].map((m) => Number(m[1]))
  assert.deepEqual(indexes, [0, 2])
  assert.equal(checklist(md).total, 3)
  assert.match(toggleChecklistItem(md, 2), /- \[ \] two$/)
  assert.match(html, /<li class="md-task d0 is-done" data-line="5">.*aria-checked="true"/)
  assert.match(html, /<pre data-line="3"><code>- \[ \] in code<\/code><\/pre>/)
})

test('headings, lists, quotes, rules and paragraphs', () => {
  const html = renderMarkdown('## Title\ntext\nmore\n\n- a\n- b\n1. c\n> quote\n---', 'description')
  assert.match(html, /<p class="md-h md-h2" data-line="0">Title<\/p><p data-line="2">text<br>more<\/p>/)
  assert.match(
    html,
    /<ul class="md-list"><li class="d0" data-line="4">a<\/li><li class="d0" data-line="5">b<\/li><\/ul><ol class="md-list"><li class="d0" data-line="6">c<\/li><\/ol>/
  )
  assert.match(html, /<blockquote data-line="7">quote<\/blockquote><hr data-line="8">/)
})

test('inline marks and links; only http(s) and mailto links, everything escaped', () => {
  assert.equal(inline('**b** *i* ~~s~~ `<x>`'), '<strong>b</strong> <em>i</em> <del>s</del> <code>&lt;x&gt;</code>')
  assert.match(inline('[docs](https://x.dev/a?b=1&c=2)'), /<a href="https:\/\/x.dev\/a\?b=1&amp;c=2" data-action="link"/)
  assert.ok(!inline('[x](javascript:alert(1))').includes('<a'))
  assert.ok(!renderMarkdown('<img src=x onerror=alert(1)>', 'notes').includes('<img'))
  assert.equal(inline('snake_case_name and 2*3*4'), 'snake_case_name and 2*3*4')
  assert.equal(
    inline('See https://github.com/acme/web/pull/7, and _x_'),
    'See <a href="https://github.com/acme/web/pull/7" data-action="link" data-href="https://github.com/acme/web/pull/7" title="https://github.com/acme/web/pull/7">acme/web#7</a>, and <em>x</em>'
  )
  assert.match(inline('https://x.dev/a_b_c'), /data-href="https:\/\/x.dev\/a_b_c"/, 'underscores in a URL are not emphasis')
})

test('Enter continues a list, a checklist or a numbered list, and ends an empty item', () => {
  assert.equal(continueList('- [x] done item'), '- [ ] ')
  assert.equal(continueList('  * bullet'), '  * ')
  assert.equal(continueList('3. third'), '4. ')
  assert.equal(continueList('- [ ] '), '')
  assert.equal(continueList('plain text'), null)
})

test('a click on a rendered block puts the caret at the end of its source line', () => {
  const md = '# Plan\nfirst\nsecond\n\n- [ ] step'
  const html = renderMarkdown(md, 'notes')
  const lines = [...html.matchAll(/data-line="(\d+)"/g)].map((m) => Number(m[1]))
  assert.deepEqual(lines, [0, 2, 4], 'heading, paragraph (ends on line 2), checklist item')
  assert.equal(md.slice(0, lineEndOffset(md, 2)), '# Plan\nfirst\nsecond')
  assert.equal(lineEndOffset(md, 99), md.length)
})

test('tables with alignment, escaped cells and pipes', () => {
  const html = renderMarkdown('| Name | Size |\n|:-----|-----:|\n| <a> | 1 \\| 2 |\nafter', 'note')
  assert.match(html, /<div class="md-table"><table><thead><tr data-line="0"><th>Name<\/th><th class="right">Size<\/th><\/tr><\/thead>/)
  assert.match(html, /<tr data-line="2"><td>&lt;a&gt;<\/td><td class="right">1 \| 2<\/td><\/tr><\/tbody><\/table><\/div><p data-line="3">after<\/p>/)
  assert.ok(!renderMarkdown('a | b\nplain', 'note').includes('<table'), 'a pipe alone is not a table')
})

test('notes: code blocks get a header with the language and a copy button; to-dos keep plain blocks', () => {
  const md = '```ts\nconst a = "<b>"\n```'
  assert.match(renderMarkdown(md, 'note'), /<div class="md-code"><span class="md-code-bar"><span class="md-lang">ts<\/span><button class="md-copy"[^]*<\/button><\/span><pre data-line="1"><code>const a = &quot;&lt;b&gt;&quot;<\/code><\/pre><\/div>/)
  assert.equal(renderMarkdown(md, 'description'), '<pre data-line="1"><code>const a = &quot;&lt;b&gt;&quot;</code></pre>')
})

test('a fence nested in a list item stays in the list and drops the item indentation, keeping deeper indents', () => {
  const md = '1. Run it:\n   ```sh\n   npm test\n     --watch\n  short\n\n   ```\n2. Next'
  assert.equal(
    renderMarkdown(md, 'description'),
    '<ol class="md-list"><li class="d0" data-line="0">Run it:</li><li class="md-nested"><pre data-line="5"><code>npm test\n  --watch\nshort\n</code></pre></li><li class="d0" data-line="7">Next</li></ol>'
  )
  assert.match(renderMarkdown('```\n  kept\n```', 'description'), /<code>  kept<\/code>/, 'a fence at the margin keeps its lines as written')
  assert.match(renderMarkdown('1. a\n\n2. b', 'note'), /<\/ol><ol class="md-list" start="2"><li class="d0" data-line="2">b/, 'a list split by a blank line keeps counting')
})

test('quotes join across lines; deep headings cap at h3; trailing hashes and ___ rules', () => {
  const html = renderMarkdown('> one\n> two\n\n#### Deep ##\n___', 'note')
  assert.equal(html, '<blockquote data-line="1">one<br>two</blockquote><p class="md-h md-h3" data-line="3">Deep</p><hr data-line="4">')
})
