import { AGENT_BRIEF } from './ui/guide'

export type ConvertInput = { repo: string; folder: string; project: string; files: { file: string; error: string }[] }

/** Most failing files listed in one brief. */
export const CONVERT_LIMIT = 100

// eslint-disable-next-line no-control-regex
const clean = (s: string): string => s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim()

// The smallest valid file, as the guide shows it; the rest of the guide is about hand-offs.
const MINIMAL = /```md\n[\s\S]*?```/.exec(AGENT_BRIEF)?.[0] ?? '```md\n---\ntitle: What needs doing\n---\n```'

const FULL = `\`\`\`md
---
title: "Fix: login redirect on Safari"
status: doing
priority: high
labels: [auth, web]
links:
  - https://example.com/issues/42
  - owner/repo#42
created: 2024-03-01
assignee: sam
---

What done looks like.

## Notes

Anything learned along the way.
\`\`\``

// A list file without addresses, as an agent writes one.
const LIST = `\`\`\`md
---
kanso: list
---

## Doing
- [ ] Rate-limit the public API !high #api due:2024-06-01
  100 req/min per token.
  Notes:
  Assignee: sam
  - [x] Pick the limiter done:2024-05-28

## Ready
- [ ] Update the readme #docs
\`\`\``

const fileList = (files: ConvertInput['files']): string => {
  const shown = files.slice(0, CONVERT_LIMIT).map(({ file, error }) => `- \`${clean(file)}\`: ${clean(error)}`)
  if (files.length > CONVERT_LIMIT) shown.push(`- …and ${files.length - CONVERT_LIMIT} more`)
  return shown.join('\n')
}

const formatSection = (): string => `## Target format
The smallest valid file:

${MINIMAL}

A full one:

${FULL}

Rules of the format that matter here:
- Front matter between \`---\` lines at the very top; only \`title\` is required.
- \`status\`: one of backlog, ready, doing, review, done. Default ready.
- \`priority\`: high, med, low, or leave it out.
- \`labels: [a, b]\`: lower-case kebab-case words, no spaces or punctuation besides \`-\`, no \`#\` (e.g. \`phase-1\`, \`search-rewrite\`).
- \`links:\` URLs or \`owner/repo#123\`, one per \`  - \` line.
- \`created\`, \`updated\`, \`completed\`: ISO dates, only when the source has them.
- Other keys are kept as they are.
- Body = description (what done looks like). Everything after the last \`## Notes\` line is notes.

A list file holds many small to-dos, one checkbox line each:

${LIST}

Rules of a list file:
- \`kanso: list\` in the front matter at the very top; keep its other front-matter lines.
- Sections \`## Backlog\`, \`## Ready\`, \`## Doing\`, \`## Review\`, \`## Done\` set the status; \`[x]\` is done. Items before any section are ready.
- An item is one \`- [ ] title\` line, then \`!high\`/\`!med\`/\`!low\`, \`#label\`, links, and \`key:value\` for any other value (no spaces in it, e.g. \`due:2024-06-01\`). No address: Private Todo adds one on Refresh.
- Lines indented two spaces under an item are its description; a checkbox indented two spaces is a sub-issue.
- A line \`Notes:\` under the description starts the item's notes: the lines after it, indented the same.
- \`done:YYYY-MM-DD\` on a done item is the day it was done, \`created:YYYY-MM-DD\` the day it was made; only when the source has them.
- Write \`- [ ] \` exactly (not \`- []\`), priorities only as \`!high\`/\`!med\`/\`!low\`, and done as \`[x]\` (not \`@done\`).`

// Mapping rules after the brief's own intro line; each brief says where the to-dos go.
const MAPPING_RULES = `- Invalid values: \`state: open|todo\` → ready, \`in-progress|wip|started\` → doing, \`blocked|waiting|later|someday\` → backlog, \`closed|done|fixed\` → done.
- Priority words: urgent/high/P0/P1/(A)/⏫/🔺 → high; medium/normal/P2/(B)/🔼 → med; low/P3+/(C)/🔽/⏬ → low.
- Any other key (assignee, due, milestone, number, recurrence, context…): leave it in the front matter, or as a \`key:value\` token on a list line. Drop nothing.
- Broken front matter (no closing \`---\`, bad indentation, unquoted \`: \` or \`#\`): repair it in place.
- A file holding many tasks (checklist, task list, plan with phases, one-task-per-line list): each top-level task becomes one to-do. \`[x]\` or \`x \` → done; otherwise status from the enclosing heading (Doing/In progress → doing, Review → review, Later/Backlog/Someday → backlog, Done → done), else ready. A heading that is a topic, not a stage, becomes a label: shorten it to its topic in kebab-case. Nested items become sub-issues in a list file, or a \`- [ ]\`/\`- [x]\` checklist in a single file's description. Inline \`#tag\`, \`+project\`, \`@context\` → labels. A single file made from it gets a Notes line \`Source: <original file>\`.
- Logs, history and prose that are not tasks: do not turn into to-dos.`

// How a new to-do's title is cut from its task; both briefs use it.
const TITLE_RULE = `A new to-do's title is the task's first sentence, word for word (minus checkbox, dates, priority marks, tags and other markers), at most about 80 characters. When the task text is longer, the rest of it goes, word for word, at the top of the body (the description). Never reword or shorten words; split only at a sentence end (or, for a single long sentence, at a natural break such as \`:\` or \` — \`). Drop a trailing comma, colon, semicolon or dash from the title (the body keeps the full text).`

// Safety rules after the brief's own first line.
const SAFETY_RULES = `- Never write \`id\`, \`ref\` or \`parent\`; Private Todo assigns addresses on Refresh.
- Never invent dates, priorities or tasks. If an item is unclear, convert it with status backlog and quote the source line under \`## Notes\`.
- Do not commit, stage, delete or move files.`

// The self-check list; `scope` holds the brief's own checks, placed after the shared format checks.
const selfCheck = (scope: string[]): string =>
  [
    'Line 1 is `---` and a later line is exactly `---`.',
    '`title:` is present and not empty in each single file; values with `: `, `#`, quotes or a leading digit are in double quotes.',
    '`status` and `priority`, if present, use only the values above; dates are ISO.',
    'No `id`, `ref`, `parent` or address you added.',
    'Every source task appears exactly once, as a file or a list line; no source value was dropped.',
    'A list file has `kanso: list` in its front matter, and each item is one `- [ ]` or `- [x]` line under a status section.',
    ...scope,
    "Each new title is the task's first sentence, word for word, at most about 80 characters; the rest of a longer task is word for word at the top of the body.",
    'Every label is lower-case kebab-case: no spaces or punctuation besides `-`.'
  ]
    .map((line, i) => `${i + 1}. ${line}`)
    .join('\n')

const TABLE = 'Then reply with a table: file, title, status, and any item you were unsure of. Private Todo reads the files within a few seconds.'

/** The self-contained brief an agent follows to make every file in a connected folder parse. */
export function convertBrief({ repo, folder, project, files }: ConvertInput): string {
  return `# Convert to-do files for Private Todo

Repository: \`${repo}\`
Folder: \`${folder}\` (project **${project}**)

Private Todo reads this folder as one to-do per \`.md\` file, or one per line in a list file (front matter \`kanso: list\`). The files below do not parse yet. Convert them so every file in the folder parses. Do not commit; the user reviews with \`git diff\`.

Before you start:
- Change only the files listed under Files that fail and the new files you create. Every other file already reads fine: leave it exactly as it is, byte for byte, even if it looks different from the format below.
- Do not convert files that are not \`.md\` (such as \`todo.txt\` or \`done.txt\`); Private Todo imports those itself.
- In a file you fix in place, change only what the error names; keep every other key, value and line exactly as written (no renaming keys, no reformatting dates or lists). A checklist you make a list file is the one exception (see Mapping).
- ${TITLE_RULE}

## Files that fail
${fileList(files)}

${formatSection()}

## Mapping
Private Todo already reads a file without front matter (title from the first \`# heading\`, else the file name) and the aliases \`state\`, \`tags\`, \`url\`, \`created_at\`, \`closed_at\`. A file that fails has something else wrong; fix only that and keep the file name.
${MAPPING_RULES}
- A file reported as holding tasks (\`holds N tasks\`) that is a checklist: make it a list file in place, with no new files. Add \`kanso: list\` to its front matter (or a front matter at the top) and move each item under its status section; keep each item's text and nesting as written. Only when it is not a checklist (a plan with phases, long tasks), split it: one new file per top-level task in \`${folder}\`, named from the title in kebab-case, and the original goes in \`.kansoignore\` (see Safety).

## Safety
- Edit only inside \`${folder}\`. A file that is one task, or a checklist you make a list file: fix it in place and keep its name. A file you split: leave the original untouched, add new files, and add the original's file name on its own line to \`${folder}/.kansoignore\` (create it if missing) so Private Todo stops reading it.
${SAFETY_RULES}

## Self-check before you finish
For every file you created or changed, confirm:
${selfCheck([
  '`git status` shows changes only to listed files and your new files; no file other than `.md` was converted.',
  'In each file fixed in place, only the lines the error named changed; in a checklist made a list file, only the marker, the sections and where items sit.'
])}

${TABLE}
`
}

/** The self-contained brief an agent follows to gather a repo's existing to-do lists into a newly connected folder. */
export function setupBrief({ repo, folder, project }: { repo: string; folder: string; project: string }): string {
  return `# Set up to-do files for Private Todo

Repository: \`${repo}\`
Folder: \`${folder}\` (project **${project}**)

Private Todo reads this folder as one to-do per \`.md\` file, or one per line in a list file. Gather the to-dos this repository already keeps elsewhere into it. Do not commit; the user reviews with \`git diff\`.

## Steps
1. Look through the repository for existing to-do lists: \`TODO\`, \`TASKS\`, \`PLAN\`, \`ROADMAP\`, \`CHECKLIST\` and \`BACKLOG\` files (any case, any extension, anywhere in a name such as \`launch-checklist.md\`), \`todo.txt\`, folders like \`todos/\`, \`tasks/\` and \`agent/todos/\`, issue-like markdown (one task or bug per file), and any markdown file whose content is mostly a task checklist (lines starting with \`- [ ]\`, \`- [x]\` or \`* [ ]\`). Design notes, plans written as prose, brainstorms and docs are not to-do lists unless they hold task checkboxes.
2. List what you found, with the number of tasks in each, before you write anything. If you found more than one source, convert them all only when each is clearly a task list; when unsure about one, list it and skip it.
3. Convert every open and done task: each small one (one or two lines) becomes an item of one list file, \`${folder}/todo-list.md\`; each bigger one (a longer description, notes, its own steps) becomes its own \`.md\` file in \`${folder}\`, named from the title in kebab-case. Both formats are below. ${TITLE_RULE}
4. A source list that lives inside \`${folder}\`: add its file name on its own line to \`${folder}/.kansoignore\` (create it if missing) so Private Todo stops reading it.

${formatSection()}

## Mapping
Each source task becomes one to-do, a list line or a file; keep every value it has.
${MAPPING_RULES}

## Safety
- Write only inside \`${folder}\`. Never change, move or delete any file outside it; the original lists stay as they are.
${SAFETY_RULES}

## Self-check before you finish
For every file you created, confirm:
${selfCheck([
  `\`git status\` shows changes only inside \`${folder}\`; no file outside it was touched.`,
  `Every source list inside \`${folder}\` is named in \`${folder}/.kansoignore\`; \`todo-list.md\` is not.`
])}

${TABLE}
`
}
