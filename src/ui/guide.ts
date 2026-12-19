// The Guide page: what Private Todo does, in short sections, and instructions to hand an agent.
import { esc } from './html'
import { inline } from './markdown'
import { BOARD_ICON, COPY, copyButton, EXPAND_ICON, type Copied } from './view'

/** A list file, as the Guide and the agent instructions show it. */
export const LIST_EXAMPLE = [
  '---',
  'kanso: list',
  '---',
  '',
  '## Doing',
  '- [ ] GEN-2 Ship dark mode !high #ui acme/web#42 due:2026-12-20',
  '  Follow the Orca theme in every view.',
  '  Notes:',
  '  Safari still flashes white on load.',
  '  - [x] GEN-5 Theme tokens #ui done:2026-12-06',
  '  - [ ] GEN-7 Details drawer !med @review',
  '',
  '## Ready',
  '- [ ] GEN-9 Rotate the GitHub token !high #security'
]

/** Ready to paste into AGENTS.md, CLAUDE.md or a prompt; true for installed plugins (see model.ts handoffText, todofile.ts). */
export const AGENT_BRIEF = `## Private Todo

The user keeps to-dos in Private Todo, a to-do list in Orca.

- A to-do handed to you starts with \`Private Todo to-do <ADDRESS>: <title>\`, then its description (what done looks like), \`Notes:\` and \`Links:\`.
- Name the address, such as WEB-12, when you report on a to-do.

In a project connected to a folder, each to-do is also a \`.md\` file in that folder of its repo; the hand-off names it on a \`File:\` line.

- Files keep their names; to-dos created in Private Todo are named \`<ADDRESS>.md\`. \`README\`, \`INDEX\`, \`CHANGELOG\`, \`AGENTS\` and \`CLAUDE\` files, and names starting with \`_\` or \`.\`, are not to-dos.
- Front matter: \`id\`, \`ref\`, \`parent\`, \`title\`, \`status\`, \`priority\`, \`labels\`, \`links\`, \`created\`, \`updated\`, \`completed\`. Other keys are kept. The description follows; notes go under \`## Notes\`.
- You may change \`status\` (backlog, ready, doing, pending, review, done) and the notes; then set \`updated\` to the current UTC time. Never change \`id\` or \`ref\`.
- An address a file already has is kept as written; Private Todo adds one only when it is missing.
- When you finish, set \`status: review\`.
- A sub-issue is a file with \`parent: <ADDRESS>\`, its parent's address; a sub-issue cannot have its own.
- To add a to-do, create a new \`.md\` file in the folder; only \`title\` is needed:

\`\`\`md
---
title: What needs doing
---
\`\`\`

A folder may also hold list files: \`.md\` files whose front matter has \`kanso: list\`. Each checkbox line is a to-do:

\`\`\`md
${LIST_EXAMPLE.join('\n')}
\`\`\`

- The \`## Backlog\`, \`## Ready\`, \`## Doing\`, \`## Review\` or \`## Done\` section above a line is its status; \`[x]\` is done.
- A line is \`- [ ] <ADDRESS> <title>\`, then any of \`!high\` \`!med\` \`!low\`, \`#label\`, links and \`key:value\` fields.
- Lines indented two spaces under it are its description; an indented checkbox is a sub-issue.
- A line \`Notes:\` under the description starts its notes: the lines after it, indented the same.
- A done line carries \`done:YYYY-MM-DD\`, the day it was done; keep a \`created:\` date as written.
- To add a to-do, add one line at the end of its section, without an address; Private Todo gives it one.
- To update a to-do, change only its own lines. Keep every address as written; never renumber or reuse one.
- When you finish one, move its lines under \`## Review\`; for a sub-issue, add \`@review\`.

Common mistakes in a list file:

- \`- [] \` or \`-[ ]\`: write \`- [ ] \`, with a space in the brackets and after the dash.
- \`!urgent\`: the priorities are \`!high\`, \`!med\` and \`!low\` only.
- \`@done\`: mark a line done with \`[x]\`.
- Renumbering addresses: an address never changes, even out of order.
- Deleting a finished line: check it with \`[x]\` instead; a deleted line deletes its to-do.

Private Todo reads file changes within a few seconds. A line it cannot read is shown to the user, and its to-do stays as it was until the line reads again.

Optional, on development loads only: \`orca plugin dev request local.todo-private todos.list --json\`
`

/** Quick add examples, as typed. */
export const QUICK_ADD_EXAMPLES = ['Fix login on Safari #auth !high +web', 'Review acme/web#42 !low']

type Key = { keys: string[]; text: string }
/** `items`: inline markdown; `{expand}` and `{board}` stand for the header's icons. */
type Section = { id: string; title: string; lead?: string; items: string[]; code?: string[]; keys?: Key[]; after?: string }

export const GUIDE_SECTIONS: readonly Section[] = [
  {
    id: 'basics',
    title: 'Basics',
    items: [
      'Five statuses: Backlog, Ready, In progress, In review, Done. Click the circle to mark a to-do done; drag to move it.',
      'List or board: {board} in the header switches. {expand} opens either in a large tab of its own.',
      'Click **All work** to focus on one project, repo or workspace.',
      '**Follow workspace** in that menu shows the repo open in Orca: its project, else its to-dos; any other pick turns it off.',
      '**Priority** shows one level at a time; the bar on top is your progress by status.',
      'Click a to-do for its details: description, checklists, labels, links and agents.',
      'Sub-issues split a to-do one level deep; `^WEB-12` in quick add files one under WEB-12.',
      'A project can keep its to-dos in its repo, one per file or many in a list file; see To-dos as files.'
    ]
  },
  {
    id: 'quick-add',
    title: 'New to-do',
    lead: 'New to-do (or N) opens a full page:',
    items: [
      'The title on top, the description under it: markdown, `- [ ]` makes a checklist.',
      'Status, priority, assignee, project and labels below; a focused project is already chosen.',
      'Ctrl+Enter (⌘+Enter on Mac) creates it; Create another keeps the page for the next one.',
      'Esc closes and keeps the draft for next time.'
    ]
  },
  {
    id: 'keys',
    title: 'Keys and gestures',
    keys: [
      { keys: ['N'], text: 'New to-do.' },
      { keys: ['/'], text: 'Search the to-dos.' },
      { keys: ['Esc'], text: 'Close the details, a page or the search.' },
      { keys: ['⌘[', '⌘]'], text: 'Back and forward; Ctrl on Windows and Linux.' }
    ],
    items: [],
    after: 'The mouse’s back and forward buttons and a two-finger swipe do the same, in the pane under the pointer: to-dos or Notes.'
  },
  {
    id: 'agents',
    title: 'Working with agents',
    lead: 'Every to-do has an address such as `WEB-12`; click it in the details to copy it. In the details:',
    items: [
      '**Assignee** is you or one of your Orca bots; its picture shows on the to-do. **Send** writes the to-do into the bot’s chat. A bot’s own agent that takes a to-do nobody has puts the bot on it.',
      '**Comments** are your talk with the bot: yours goes into its chat, and a card it waits on says **Answer**. **Unanswered** over the list shows only those.',
      '**To check** holds what a bot wants you to look at: before and after, how to reproduce it and how to test it.',
      '**Link a past session** ties in one you already ran.',
      '**Send to session** pastes the to-do into a running agent’s prompt. An agent in another workspace is shown first.',
      '**Copy for agent** copies the same hand-off for anywhere else.',
      'Linked agents show their live state; click one to jump back or resume it.',
      'Status follows the agent: working → In progress, done → In review.',
      'An agent running in Orca can also claim a to-do itself, through the CLI on development loads.',
      'In a project connected to a folder, the hand-off names the to-do’s file. Files Private Todo cannot read show under the project in Manage projects; **Send to agent** or **Copy brief** has an agent convert them.',
      'A todo.txt in the folder or at the repo root shows there too; **Import** writes one file per task and leaves the original. Once an agent splits a file with many tasks, the original stays: list its name in `.kansoignore` and Private Todo stops reading it.',
      'Split a large to-do into sub-issues and hand each to its own agent; each hand-off names its parent.'
    ]
  },
  {
    id: 'files',
    title: 'To-dos as files',
    lead: 'A project can keep its to-dos in a folder of its repo: each `.md` file is one to-do, and Private Todo keeps both in sync. A file looks like this:',
    code: ['---', 'title: Fix login on Safari', 'status: ready', 'priority: high', '---', 'Done when Safari logs in.'],
    items: [
      'The lines between the `---` marks are the front matter: short `key: value` settings. Only `title` is needed; the text below is the description.',
      'To connect, click the folder button in the header, or **Connect folder** in Settings › Projects. Pick the repo, a folder and the project.',
      'Private Todo suggests folders that hold files with front matter, or are named like todos or tasks, plus `.kanso/todos` as a new one.',
      'A repo can name its folder in a committed `.kanso/config.json`: `{ "todos": "agent/todos" }`. Open repos with it, or with the **Default folder** from Settings, are offered for connecting at the top of the list.',
      'The same file can set `prefix` (2–6 uppercase letters or digits, starting with a letter) and `project`, the project an offer creates. The prefix applies to new to-dos, in Settings › Projects too; existing ones keep their addresses.',
      'A file with several tasks shows to convert. **Use as list** reads it as a list file; or an agent splits it, and listing the original in `.kansoignore` stops Private Todo reading it.',
      'A todo.txt shows under the project too; **Import** writes one file per task and leaves the original.',
      '**Let an agent set it up** has an agent find your existing lists and move them into the folder. The details of each to-do show its file under **File**, with **Open**.'
    ]
  },
  {
    id: 'lists',
    title: 'List files',
    lead: 'Many small to-dos can share one file. Add `kanso: list` to its front matter and each checkbox line is a to-do:',
    code: LIST_EXAMPLE,
    items: [
      'Sections set the status: `## Backlog`, `## Ready`, `## Doing`, `## Review`, `## Done`. `[x]` is done; other headings and text stay as they are.',
      'On a line, after the address and title: `!high` `!med` `!low` priority · `#label` · links · `@review` status · `key:value` kept as written.',
      'Indented lines are the description; an indented checkbox is a sub-issue. A `Notes:` line under the description starts the notes, indented the same.',
      '`done:2026-12-06` is written when a to-do is done; `created:` is kept when a line has it.',
      'Editing a to-do rewrites only its lines; a new one goes to the end of its section. Agents and other dates stay in Private Todo.',
      'Private Todo reads a changed file within a few seconds; Refresh reads at once.',
      'Lines it cannot read show in a bar at the top of the list, with **Open**; their to-dos stay as they were until the line reads again. A warning is a line read, maybe not as meant.',
      'Common mistakes: `- [] ` for `- [ ] `; `!urgent` (only `!high` `!med` `!low`); `@done` for `[x]`; renumbering addresses; deleting a finished line instead of checking it, which deletes its to-do.',
      'When a to-do outgrows its line, **Move to its own file** under **File** in its details.',
      'Prefer separate files for work agents do in parallel: two branches adding to one section conflict when merged.'
    ]
  },
  {
    id: 'practice',
    title: 'Good practice',
    items: [
      'One to-do per agent task, with the outcome in its description: the hand-off is all the agent gets.',
      'Use the address when you talk to an agent about a to-do.',
      'Notes for scratch, to-dos for work.',
      'Connect a project to a folder (the folder button in the header, or Settings › Projects › Connect folder) when its to-dos belong in the repo; edits agents make there show within seconds.',
      'Look over In review before you mark it Done.'
    ]
  },
  {
    id: 'agent-brief',
    title: 'For your agent',
    lead: 'Paste this into AGENTS.md, CLAUDE.md or an agent’s prompt.',
    items: []
  }
]

const ICONS: Record<string, string> = { expand: EXPAND_ICON, board: BOARD_ICON }
const text = (md: string): string => inline(md).replace(/\{(\w+)\}/g, (all, name: string) => (ICONS[name] ? `<span class="guide-icon">${ICONS[name]}</span>` : all))

/** One block per line, so a wrapped bullet hangs under its text. */
const codeHtml = (lines: readonly string[]): string =>
  `<pre class="guide-code"><code>${lines.map((l) => `<span class="gl${l.startsWith('- ') ? ' is-item' : ''}">${esc(l) || ' '}</span>`).join('')}</code></pre>`

function sectionHtml(s: Section, copied: Copied): string {
  const lead = s.lead ? `<p class="guide-lead">${text(s.lead)}</p>` : ''
  const code = s.code ? codeHtml(s.code) : ''
  const keys = s.keys
    ? `<ul class="guide-keys">${s.keys.map((k) => `<li><span class="guide-kbd">${k.keys.map((key) => `<kbd>${text(key)}</kbd>`).join('')}</span><span>${text(k.text)}</span></li>`).join('')}</ul>`
    : ''
  const items = s.items.length ? `<ul class="guide-list">${s.items.map((i) => `<li>${text(i)}</li>`).join('')}</ul>` : ''
  const after = s.after ? `<p class="guide-lead">${text(s.after)}</p>` : ''
  const brief =
    s.id === 'agent-brief'
      ? `<div class="guide-brief"><div class="guide-brief-bar"><span>markdown</span>${copyButton('copy-brief', 'text-btn guide-copy', 'Copy the instructions', `${COPY}Copy`, copied)}</div>${codeHtml(AGENT_BRIEF.trimEnd().split('\n'))}</div>`
      : ''
  return `<section class="guide-sec" id="g-${s.id}" aria-labelledby="g-${s.id}-h"><h2 class="guide-h" id="g-${s.id}-h">${s.title}</h2>${lead}${code}${keys}${items}${after}${brief}</section>`
}

/** `nav`: the page's way out (pageNavHtml); `copied`: the instructions' Copy feedback. */
export const guideHtml = (nav: string, copied: Copied): string =>
  `${nav}\n<h1 class="page-title">Guide</h1>\n<div class="guide">${GUIDE_SECTIONS.map((s) => sectionHtml(s, copied)).join('')}</div>`
