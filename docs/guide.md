# Todo Kanso guide

The same in short, with instructions for your agent: the **?** in the panel's header, or **Guide** in Settings.

## Quick add

```
Fix login #auth !high +web acme/web#42
```

`#label` · `!high` `!med` `!low` · `+project` · `^WEB-12` (a sub-issue of WEB-12; it starts with its project and labels) · links (URLs or `owner/repo#123`)

## CLI

Agents and scripts call Todo Kanso's requests with `orca plugin dev request`, which works when Todo Kanso is loaded as a development plugin (key `local.todo-kanso`).

```sh
K=local.todo-kanso
orca plugin dev request $K todos.list --data '{"filter":"active"}' --json
orca plugin dev request $K todos.add --data '{"text":"Fix login #auth !high +web"}' --json
orca plugin dev request $K todos.get --data '{"ref":"WEB-12"}' --json
orca plugin dev request $K todos.update --data '{"id":"<id>","status":"review"}' --json
orca plugin dev request $K todos.add --data '{"text":"Write the tests","parent":"WEB-12"}' --json
orca plugin dev request $K notes.add --data '{"body":"# Findings\n- [ ] Check the cache"}' --json
```

An agent running in an Orca terminal can claim a to-do:

```sh
orca plugin dev request $K todos.claim --data "{\"id\":\"<id>\",\"workspace\":\"$ORCA_WORKSPACE_ID\",\"terminal\":\"$ORCA_TERMINAL_HANDLE\"}" --json
```

| Area | Requests |
| --- | --- |
| To-dos | `todos.list` (`filter?`, `priority?`, `query?`, `project?`, `repo?`), `todos.get` (`ref` or `id`), `todos.add` (`text`, `project?`, `status?`, `parent?`), `todos.update` (`id` plus any of `title`, `status`, `priority`, `tags`, `description`, `notes`, `project`, `links`, `parent`), `todos.move` (`id`, `status?`, `beforeId?`), `todos.remove` (`id`), `todos.clearDone` (`ids?`), `todos.projects`, `todos.refresh` (`project?`), `todos.moveToFile` (`id`), `todos.resolveConflict` (`id`, `use`: `mine` or `file`) |
| Agents | `todos.start` (`id`, `workspaceId`, `agent`), `todos.claim` (`id`, `workspace`, `terminal`, `agent?`), `todos.send` (`id`, `terminalId`), `todos.linkSession` (`id`, `sessionId`), `todos.unlinkSession` (`id`, `key`), `sessions.open` (`id`, `key`), `sessions.recent` (`workspaceId?`), `agents.running`, `workspaces.list` |
| Notes | `notes.list`, `notes.add` (`body`, `title?`, `source?`), `notes.update` (`id`, `title?`, `body?`), `notes.remove` (`id`) |
| Labels | `tags.colors`, `tags.setColor` (`tag`, `color`) |
| Projects | `projects.list`, `projects.add` (`name`, `color?`, `repo?`), `projects.update` (`name` plus any of `rename`, `color`, `repo`; `repo: null` unlinks), `projects.setPrefix` (`name`, `prefix`), `projects.remove` (`name`), `projects.folders` (`name`, `repo?`), `projects.connect` (`name`, `repo?`, `folder?`), `projects.setup` (`name`, `repo?`, `folder?`, `terminalId`), `projects.disconnect` (`name`), `projects.convert` (`name`, `terminalId`), `projects.importTodoTxt` (`name`, `file`), `projects.makeList` (`name`, `file`) |
| Folders | `folders.offers`, `folders.connectOffers` (`repos?`), `folders.dismissOffer` (`repo`), `folders.default`, `folders.setDefault` (`folder`; `null` clears it), `files.open` (`project`, `file` relative to its folder) |
| Views | `board.open` (the large view, in the focused workspace) |

`parent` is a to-do's id or address, or `null` to clear it. Sub-issues go one level deep: a sub-issue cannot have its own, and a to-do with sub-issues cannot become one. `todos.get` adds `parent` and `children`; removing a parent keeps its sub-issues as plain to-dos.

Statuses are `backlog`, `ready`, `doing`, `review`, `done`.

## Projects

**Manage projects…** at the bottom of the focus menu (or **Projects** in Settings) lists every project, even one without to-dos. From a project's `⋯` menu:

- **Rename**: its to-dos follow, keep their addresses, and new ones keep its prefix (`WEB-12` stays `WEB-12`). A project filed in the repo named like it stays linked to that repo.
- **Colour** and **Repository**: the repository is an Orca workspace's repo (`project` in `workspaces.list`). Focusing on that repo shows the project's to-dos.
- **Folder**: **In Kanso** (the to-dos live only in Orca), a folder in the repo, or **Other folder…**. See [Connect folder](#connect-folder).
- **Delete**: a connected project's to-dos are deleted from Kanso and its files stay in the folder, so connecting again reads them back; a project without a folder moves its to-dos to No project. **Delete all** in the No project list clears the leftovers.

`+name` in quick add and the details' Project field create a project when it is new.

**Follow workspace** in the focus menu makes the list follow the workspace open in Orca: the project linked to its repo (one with a folder first, then by name), else the repo when to-dos link to it, else All work. Worktrees of a repo show the same list, and the panel and the large view follow together. Picking anything else in the menu turns it off.

## Connect folder

A project lives in Todo Kanso only, or is connected to a folder in its repo and syncs both ways with it: each `.md` file in the folder is one to-do. Open the **Connect a folder** page from the folder button in the header, **Connect folder** in Settings › Projects, a project's `⋯` › **Folder**, or the line in an empty project. Pick the project, its repo and the folder, then **Connect**, or **Let an agent set it up**: a running agent (or **Copy prompt**) looks through the repo for existing to-do lists and turns each task into a file in the folder (request `projects.setup`: `name`, `repo?`, `folder?`, `terminalId`). The Guide's **To-dos as files** section explains it in short. Todo Kanso scans the repo and suggests folders that hold to-dos: files with front matter, or files in folders named like `todos` or `tasks` (`12 to-dos`, `8 files · 3 to convert`), plus `.kanso/todos` as a new folder. **Other folder…** takes any path inside the repo. Connecting reads the folder's files and writes the project's to-dos there; **In Kanso** disconnects. Neither deletes a file, and Todo Kanso never commits.

- A file whose front matter has `kanso: list` holds many to-dos, one checkbox line each; see [List files](#list-files).
- Files keep their names. Only to-dos created in Todo Kanso get `<ADDRESS>.md` (`<ADDRESS>-2.md` on a clash).
- An address a file already has (`ref`, or a list line's) is kept as written; Todo Kanso adds one only when it is missing.
- Front-matter keys Todo Kanso does not know are kept when it writes the file.
- A file without front matter still reads: the title comes from its first `# heading`, else from the file name, and common keys such as `state`, `tags` or `url` are understood.
- `README`, `INDEX`, `CHANGELOG`, `LICENSE`, `CONTRIBUTING`, `AGENTS` and `CLAUDE` files, and names starting with `_` or `.`, are not to-dos.
- A file Todo Kanso cannot read is never overwritten. Manage projects shows `3 files need converting` under the project; click it for the files and their reasons, then **Send to agent** (a running agent) or **Copy brief**. The brief asks the agent to convert those files in place. Todo Kanso reads them as they change; the list shrinks until it is gone.
- A file without front matter that holds several tasks (at least two `- [ ]` lines at the start of a line, and no `# heading` on top, a list name such as `todo.md` or `backlog.md`, or tasks under two or more `## ` headings) shows to convert as `holds 5 tasks; add "kanso: list" to its front matter to read it as a list, or split it into files`. **Use as list** (`projects.makeList`: `name`, `file`) adds the marker and reads it as a [list file](#list-files). A `# Title` file whose checklist is its steps stays one to-do.
- `.kansoignore` in the folder lists files Todo Kanso never reads, one name per line (`#` comments; a trailing `*` matches a prefix). The brief asks agents to make a checklist a list file in place; a file they split instead stays untouched, with its name added there. Todo Kanso never writes it.
- A `todo.txt` in the folder or at the repo root (with `done.txt` next to it) shows under the project as `todo.txt · 3 tasks` with **Import**: one new `.md` per task, named from its title, with a `Source:` line in its notes. Priorities, dates, `+project` and `@context` labels, `key:value` pairs and links carry over; the `.txt` is never changed. Once imported it is not offered again until it changes. The request is `projects.importTodoTxt` (`name`, `file`, repo-relative).
- The details of a to-do in a connected project show its **File** (repo-relative) with **Open**, which opens it in the editor (`todos.openFile`, `id`).
- Under a connected project Manage projects also says when the folder is missing (**Reconnect**) or its repo is not open in Orca.

Each file looks like this:

```md
---
id: mx6gpan3-yubw1z
ref: WEB-12
parent: WEB-3
title: "Fix: the login bug"
status: doing
priority: high
labels: [auth]
links:
  - https://github.com/acme/web/issues/7
created: 2026-12-01T10:00:00.000Z
updated: 2026-12-02T09:30:00.000Z
completed:
---

Description in markdown.

## Notes

Notes in markdown.
```

Todo Kanso checks connected folders every 2 seconds (every 5 seconds after a minute with no changed file and no use of Todo Kanso) and reads a file once it has stopped changing for half a second, so edits from an agent or an editor show by themselves; its own writes are not read back. The header's Refresh button (shown when a project is connected), **Todo Kanso: Reload to-dos from files** and `todos.refresh` read at once. New files become to-dos (a `title` is enough), changed files update theirs, deleted files remove theirs. When both sides changed, the newer `updated` wins. `parent` (only on sub-issues) is the parent's address; an address it cannot find is reported and the to-do is kept as a plain one.

When a file or list item changed outside while you edited its to-do in Todo Kanso, the file wins and your edit is kept aside: the to-do's details say "Changed in the file while you were editing; your edit was not saved." **Use mine** writes your edit over it, **Keep file** drops it.

### List files

Many small to-dos can share one markdown checklist. A file in the folder whose front matter has the line `kanso: list` is read as one (its other front-matter lines are kept):

```md
---
kanso: list
---

## Doing
- [ ] GEN-2 Ship dark mode !high #ui acme/web#42 due:2026-12-20
  Follow the Orca theme in every view.
  Notes:
  Safari still flashes white on load.
  - [x] GEN-5 Theme tokens #ui done:2026-12-06
  - [ ] GEN-7 Details drawer !med @review

## Ready
- [ ] GEN-9 Rotate the GitHub token !high #security
```

- **Sections** set the status of the items under them, in any case: `## Backlog` (also Later, Someday), `## Ready` (To do, Todo, Open, Next), `## Doing` (In progress, WIP), `## Review` (In review), `## Done` (Closed, Shipped). Items before any section are Ready. Other headings and text are kept as they are and change no status.
- **Items** are `- [ ]` or `- [x]` lines (`* ` too) at the start of a line; `[x]` is done whatever the section. An optional address comes first, then the title and any of these tokens:

| Token | Means |
| --- | --- |
| `!high` `!med` `!low` | priority |
| `#tag` | label |
| `^GEN-2` | parent |
| URLs, `owner/repo#123` | links |
| `@backlog` `@ready` `@doing` `@review` | status, over the section's |
| `key:value` | another field, such as `due:2026-12-20`, kept as written |
| `done:2026-12-06` | the day it was done; written when it is done |
| `created:2026-12-01` | the day it was made; kept when the line has it |

- **Description**: lines under an item indented at least two spaces (four under a sub-issue) that are not checkboxes. A description line that is exactly `---` is written back as `***`.
- **Sub-issues**: a checkbox indented two to four spaces under an item. Its status is `[x]`, else its `@status`, else its parent's section. Deeper checkboxes are part of its description.
- **Notes**: a line that is exactly `Notes:`, indented like the description, starts the notes; the lines after it, indented at least as deep, are the notes until the next item. Todo Kanso writes them after the description.
- Other dates, agent sessions and step checklists do not fit on a line: they stay in Todo Kanso, or the to-do needs its own file.
- When Todo Kanso reads the file, items without an address get one, written after the checkbox. That is the only change Todo Kanso makes to a list file without an edit in Todo Kanso.
- Editing a to-do rewrites only its own lines; a new status moves it to the end of that section (added when missing). New to-dos go to the end of their section, or under their parent. Todo Kanso re-reads the file right before writing; an item that changed outside since it was last read is not overwritten, and its to-do shows the conflict.
- A to-do created in Todo Kanso goes into the folder's list file when there is one (with several, the one named `todo-list.md` in any case, else the first by name); otherwise into `<ADDRESS>.md`.
- The details show its file as `agent/todos/todo-list.md › GEN-4` with **Open** and **Move to its own file** (`todos.moveToFile`, `id`): the line leaves the list and `<ADDRESS>.md` takes its fields. `todos.get` gives the list file as `file`, with `list: true`.
- Folder suggestions count list items as to-dos: `1 list · 12 to-dos`.
- Prefer separate files for bigger work and for agents working in parallel: two branches adding to the end of one section conflict when merged, and separate files never do.

**Problems** show in a bar at the top of the list, such as `todo-list.md: 2 lines not read · 1 warning · Show`; **Show** lists each as `file:line — message` with **Open**. A line not read (a malformed checkbox, a duplicate address, an item without a title) never removes its to-do: it stays as it was until the line reads again. A warning is a line read, maybe not as meant (`!urgent`, `@done`, a parent address no to-do has). The bar goes away once the file is fixed.

**Common mistakes** agents make in a list file:

- `- [] `, `-[ ]` or `- [ x]` instead of `- [ ] ` or `- [x] `.
- `!urgent` instead of `!high`, `!med` or `!low`.
- `@done` instead of `[x]`.
- Renumbering addresses; an address never changes.
- Deleting a finished line instead of checking it: a deleted line deletes its to-do.

### Repo-declared folders

A repo can declare its to-do folder in a committed `.kanso/config.json`, so everyone who opens it gets the same setup:

```json
{ "todos": "agent/todos", "prefix": "WEB", "project": "Web" }
```

`prefix` sets the project's addresses: 2–6 uppercase letters or digits, starting with a letter. It applies to new to-dos; existing ones keep their addresses, and numbering continues after any address a file already has. `project` names the project an offer creates; without it the project is named after the repo. **Settings › Projects** has a **Prefix** field per project, which writes `prefix` back to this file when the project is connected.

When an open repo's declared folder exists and no project is connected to that repo, a bar at the top of the list offers it: `2 repos keep to-dos in agent/todos · Connect · ×`. **Connect** connects each to the project linked to the repo or named like it, else to a new one named after the repo or by `project`, without rewriting a file. **×** dismisses the offer. **Default folder** on Todo Kanso's Settings page does the same for repos that have that folder but no config file.

## Large view

The expand button in the panel's header opens Todo Kanso in a tab of the focused workspace, with the list or the board; the tab keeps its own choice, so the panel's stays as it was. Close the tab to go back.

Orca opens tabs only for files in a workspace, so the tab is an empty file, `.kanso/To-dos`, created there once and reused. A `.kanso/.gitignore` beside it keeps both out of git; an existing one is left alone.

## Settings

Change them in Orca's Settings or on Todo Kanso's own Settings page, behind the gear in its header.

| Setting | Default | |
| --- | --- | --- |
| **Notes pane** (`notes.enabled`) | on | Show the Notes pane under the to-dos. |

**Default folder** on Todo Kanso's own Settings page: repos with this folder and no `.kanso/config.json` are offered for connecting (see [Repo-declared folders](#repo-declared-folders)).

### Version and updates

The last row of Todo Kanso's Settings, in the sidebar and the large view, shows the installed version, as written in the `orca-plugin.json` it shipped with. **Check for updates** asks GitHub for this repository's latest stable release (pre-releases and drafts never count) and says:

- **Up to date**: this copy is the latest release.
- **vX.Y.Z is out**: a newer release exists. **Get update** opens Todo Kanso's page in Orca's plugin directory, whose **Open in Orca** leads to the plugin in Orca; Orca updates it under **Settings › Plugins**. **Release notes** opens the release on GitHub.
- **Ahead of the latest release**: a development or pre-release build, newer than any release.
- Why it failed (no connection, no answer within 8 seconds, GitHub's hourly limit with the time to try again, an answer that is not a stable release), with **Try again**.

It checks only when you click, never in the background, and sends nothing about you. GitHub has a release before Orca's directory does: the directory can take up to an hour to list it, so Orca may not offer the update yet. A copy loaded from a folder (`orca plugin dev load`) or installed from Git or a local path does not update from the directory; update it where it came from. Todo Kanso never downloads or installs anything itself.

Requests: `version.get` answers `{ version }`; `version.check` answers `{ state, current, latest }` with `state` `current`, `newer` or `ahead`, or `{ state: "failed", current, reason, retryAt? }`.

## Moving from the Storage setting

The **Storage** setting is gone; each project now has its own folder. If Storage was `files`, every project that wrote to `<repo>/.kanso/todos` is connected to `.kanso/todos` on update, with no file rewritten. If it was `orca`, nothing changes.
