import { assert, test } from 'orca/testing'
import { CONVERT_LIMIT, convertBrief, setupBrief } from './convert'
import { isListFile, parseList } from './listfile'
import { parseTodoFile } from './todofile'

const input = {
  repo: '/work/acme',
  folder: 'docs/tasks',
  project: 'Web',
  files: [
    { file: 'TODO.md', error: 'missing frontmatter: the file must start with a --- line' },
    { file: 'bad\u0007name.md', error: 'status must be backlog, ready, doing, review or done, not\nwip' }
  ]
}

test('the brief names the folder, the project and every failing file', () => {
  const brief = convertBrief(input)
  assert.ok(brief.includes('`/work/acme`'))
  assert.ok(brief.includes('`docs/tasks` (project **Web**)'))
  assert.ok(brief.includes('- `TODO.md`: missing frontmatter: the file must start with a --- line'))
  assert.ok(brief.includes('- `bad name.md`: status must be backlog, ready, doing, review or done, not wip'))
  assert.ok(!/[\u0000-\u0008\u000b-\u001f]/.test(brief), 'no control characters')
})

test('the brief carries the safety rules', () => {
  const brief = convertBrief(input)
  assert.ok(brief.includes('Do not commit, stage, delete or move files.'))
  assert.ok(brief.includes('leave the original untouched'))
  assert.ok(brief.includes('Never write `id`, `ref` or `parent`'))
  assert.ok(brief.includes('leave it in the front matter'))
})

test('the list stops at the cap', () => {
  const files = Array.from({ length: CONVERT_LIMIT + 7 }, (_, i) => ({ file: `f${i}.md`, error: 'title is missing' }))
  const brief = convertBrief({ ...input, files })
  assert.ok(brief.includes(`- \`f${CONVERT_LIMIT - 1}.md\``))
  assert.ok(!brief.includes(`- \`f${CONVERT_LIMIT}.md\``))
  assert.ok(brief.includes('- …and 7 more'))
})

test('the format examples in the brief parse: two single files and a list file', () => {
  for (const brief of [convertBrief(input), setupBrief({ repo: '/work/acme', folder: 'agent/todos', project: 'Web' })]) {
    const blocks = [...brief.matchAll(/```md\n([\s\S]*?)```/g)].map((m) => m[1])
    assert.equal(blocks.length, 3)
    const [minimal, full, list] = blocks
    for (const b of [minimal, full]) assert.equal(typeof parseTodoFile(b), 'object', b)
    assert.ok(isListFile(list))
    const { items, errors } = parseList(list)
    assert.deepEqual(errors, [])
    assert.deepEqual(items.map((i) => [i.title, i.status, i.depth]), [
      ['Rate-limit the public API', 'doing', 0],
      ['Pick the limiter', 'done', 1],
      ['Update the readme', 'ready', 0]
    ])
    assert.ok(items.every((i) => i.key.startsWith('new-')), 'the example has no addresses')
    assert.equal(items[0].description, '100 req/min per token.')
    assert.equal(items[0].notes, 'Assignee: sam')
    assert.equal(items[1].done, '2024-05-28')
  }
})

test('both briefs carry the list file rules', () => {
  for (const brief of [convertBrief(input), setupBrief({ repo: '/work/acme', folder: 'agent/todos', project: 'Web' })]) {
    for (const part of [
      '`kanso: list` in the front matter',
      '`## Backlog`, `## Ready`, `## Doing`, `## Review`, `## Done` set the status',
      'An item is one `- [ ] title` line',
      '`key:value` for any other value',
      'No address: Private Todo adds one on Refresh.',
      'a checkbox indented two spaces is a sub-issue',
      'A list file has `kanso: list` in its front matter'
    ])
      assert.ok(brief.includes(part), part)
  }
})

test('both briefs explain notes and dates in a list file, and the common mistakes', () => {
  for (const brief of [convertBrief(input), setupBrief({ repo: '/work/acme', folder: 'agent/todos', project: 'Web' })]) {
    for (const part of [
      "A line `Notes:` under the description starts the item's notes",
      '`done:YYYY-MM-DD` on a done item',
      '`created:YYYY-MM-DD`',
      'Write `- [ ] ` exactly (not `- []`)',
      '(not `@done`)'
    ])
      assert.ok(brief.includes(part), part)
  }
})

test('the convert brief makes a checklist a list file and splits only other files', () => {
  const brief = convertBrief({ ...input, files: [{ file: 'TODO.md', error: 'holds 5 tasks; add "kanso: list" to its front matter to read it as a list, or split it into files' }] })
  assert.ok(brief.includes('- `TODO.md`: holds 5 tasks; add "kanso: list" to its front matter'))
  assert.ok(brief.includes('that is a checklist: make it a list file in place, with no new files.'))
  assert.ok(brief.includes("keep each item's text and nesting as written"))
  assert.ok(brief.includes('Only when it is not a checklist (a plan with phases, long tasks), split it'))
})

test('the setup brief puts small tasks in todo-list.md and bigger ones in their own files', () => {
  const brief = setupBrief({ repo: '/work/acme', folder: 'agent/todos', project: 'Web' })
  assert.ok(brief.includes('each small one (one or two lines) becomes an item of one list file, `agent/todos/todo-list.md`'))
  assert.ok(brief.includes('each bigger one (a longer description, notes, its own steps) becomes its own `.md` file in `agent/todos`'))
  assert.ok(brief.includes('`todo-list.md` is not.'))
})

// Expected conversions from the fixtures (files with front matter).
const EXPECTED: [string, string][] = [
  ["1-no-frontmatter/fix-login-redirect.md", "---\ntitle: Fix login redirect on Safari\n---\n\nAfter OAuth, Safari users land on /404 instead of /dashboard.\nDone when the redirect works on Safari 17 and an e2e test covers it.\n\n## Notes\n\nProbably the SameSite cookie.\n"],
  ["1-no-frontmatter/update-readme.md", "---\ntitle: Update readme\n---\n\nMention the new env vars in the README.\n"],
  ["2-foreign-keys/rate-limit.md", "---\ntitle: Rate-limit the public API\nstatus: doing\npriority: high\nlabels: [api, backend]\n---\n\n100 req/min per token, 429 with Retry-After.\n\n## Notes\n\nAssignee: sam\nDue: 2024-06-01\n"],
  ["3-checklist/dark-mode.md", "---\ntitle: Dark mode\nstatus: backlog\n---\n\n## Notes\n\nSource: TODO.md\n"],
  ["3-checklist/migrate-db-to-postgres-16.md", "---\ntitle: Migrate DB to Postgres 16\nstatus: doing\nlabels: [infra]\n---\n\n- [x] Dump staging\n- [ ] Test restore\n\n## Notes\n\nSource: TODO.md\n"],
  ["3-checklist/ship-v1.md", "---\ntitle: Ship v1\nstatus: done\n---\n\n## Notes\n\nSource: TODO.md\n"],
  ["4-todotxt/buy-printer-ink.md", "---\ntitle: Buy printer ink\n---\n\n## Notes\n\nSource: todo.txt\n"],
  ["4-todotxt/call-bank-about-card.md", "---\ntitle: Call bank about card\nstatus: ready\npriority: high\nlabels: [finance, phone]\ncreated: 2024-03-01\n---\n\n## Notes\n\nDue: 2024-03-05\nSource: todo.txt\n"],
  ["4-todotxt/renew-domain.md", "---\ntitle: Renew domain\nstatus: done\nlabels: [web]\ncreated: 2024-03-01\ncompleted: 2024-03-04\n---\n\n## Notes\n\nSource: todo.txt\n"],
  ["5-emoji-tasks/pay-invoice.md", "---\ntitle: Pay invoice\nstatus: done\npriority: med\ncompleted: 2024-05-02\n---\n\n## Notes\n\nSource: work.md\n"],
  ["5-emoji-tasks/water-plants.md", "---\ntitle: Water plants\nstatus: ready\n---\n\n## Notes\n\nRecurrence: every week\nScheduled: 2024-05-10\nSource: work.md\n"],
  ["5-emoji-tasks/write-quarterly-report.md", "---\ntitle: Write quarterly report\nstatus: ready\npriority: high\nlabels: [work]\n---\n\n## Notes\n\nDue: 2024-07-01\nSource: work.md\n"],
  ["6-issue/issue-142.md", "---\ntitle: \"Crash when uploading >2GB\"\nstatus: ready\nlabels: [bug, upload]\nlinks:\n  - https://github.com/acme/web/issues/142\ncreated: 2024-02-11T09:12:00Z\n---\n\nSteps to reproduce: upload a 2.1 GB file; the tab crashes.\n\n## Notes\n\nNumber: 142\nAssignees: sam\n\n**sam** (2024-02-12): can reproduce on Linux.\n"],
  ["7-plan/phase-1-index.md", "---\ntitle: \"Phase 1: index\"\nstatus: done\n---\n\n- [x] Pick tokenizer\n- [x] Build indexer\n\n## Notes\n\nSource: PLAN.md\n"],
  ["7-plan/phase-2-query-api.md", "---\ntitle: \"Phase 2: query API\"\nstatus: doing\n---\n\n- [ ] Parser for `a AND b`\n- [ ] Ranking\n\n## Notes\n\nRanking is blocked on the eval set.\nSource: PLAN.md\n"]
]

test('every expected conversion parses', () => {
  for (const [name, text] of EXPECTED) {
    const todo = parseTodoFile(text)
    assert.equal(typeof todo, 'object', `${name}: ${String(todo)}`)
  }
})

test('the brief asks to list split files in .kansoignore', () => {
  assert.ok(
    convertBrief(input).includes(
      "add the original's file name on its own line to `docs/tasks/.kansoignore` (create it if missing) so Private Todo stops reading it."
    )
  )
})

test('the brief keeps other files and titles as they are', () => {
  const brief = convertBrief(input)
  assert.ok(brief.includes('Change only the files listed under Files that fail'))
  assert.ok(brief.includes('byte for byte'))
  assert.ok(brief.includes('Do not convert files that are not `.md`'))
  assert.ok(brief.includes('change only what the error names'))
  assert.ok(brief.includes('word for word'))
  assert.ok(brief.includes('only the lines the error named changed'))
})

test('both briefs keep titles to the first sentence and move the rest into the body', () => {
  for (const brief of [convertBrief(input), setupBrief({ repo: '/work/acme', folder: 'agent/todos', project: 'Web' })]) {
    assert.ok(brief.includes("title is the task's first sentence, word for word"))
    assert.ok(brief.includes('at most about 80 characters'))
    assert.ok(brief.includes('the rest of it goes, word for word, at the top of the body'))
    assert.ok(brief.includes('Never reword or shorten words; split only at a sentence end'))
    assert.ok(brief.includes('the rest of a longer task is word for word at the top of the body'))
    assert.ok(!brief.includes("task's own text"))
    assert.ok(brief.includes('Drop a trailing comma, colon, semicolon or dash from the title (the body keeps the full text).'))
  }
})

test('the brief asks for kebab-case labels', () => {
  const brief = convertBrief(input)
  assert.ok(brief.includes('lower-case kebab-case words, no spaces or punctuation besides `-`'))
  assert.ok(brief.includes('`phase-1`'))
  assert.ok(brief.includes('10. Every label is lower-case kebab-case'))
})

test('the setup brief names the place, what to look for, and the rules', () => {
  const brief = setupBrief({ repo: '/work/acme', folder: 'agent/todos', project: 'Web' })
  assert.ok(brief.includes('`/work/acme`'))
  assert.ok(brief.includes('`agent/todos` (project **Web**)'))
  for (const target of ['`TODO`', '`TASKS`', '`PLAN`', '`ROADMAP`', '`todo.txt`', '`todos/`', '`tasks/`', '`agent/todos/`', 'issue-like markdown']) {
    assert.ok(brief.includes(target), target)
  }
  assert.ok(brief.includes('`agent/todos/.kansoignore`'))
  assert.ok(brief.includes('Do not commit, stage, delete or move files.'))
  assert.ok(brief.includes('Never change, move or delete any file outside it'))
  assert.ok(brief.includes('Private Todo reads the files within a few seconds.'))
  assert.ok(brief.includes('## Target format') && brief.includes('## Mapping') && brief.includes('## Self-check'))
})

test('the setup brief finds checklist files and skips prose', () => {
  const brief = setupBrief({ repo: '/work/acme', folder: 'agent/todos', project: 'Web' })
  for (const target of ['`CHECKLIST`', '`BACKLOG`', '`launch-checklist.md`', 'mostly a task checklist', '`* [ ]`']) assert.ok(brief.includes(target), target)
  assert.ok(brief.includes('Design notes, plans written as prose, brainstorms and docs are not to-do lists unless they hold task checkboxes.'))
  assert.ok(brief.includes('before you write anything'))
  assert.ok(brief.includes('when unsure about one, list it and skip it'))
})
