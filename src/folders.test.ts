import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { assert, test } from 'orca/testing'
import { scanTree } from './filesync'
import { type DirSample, rankFolders, SCAN_LIMITS, skipDir } from './folders'

const kanso = (n: number) => ({ name: `WEB-${n}.md`, text: `---\nid: k${n}\nref: WEB-${n}\ntitle: Kanso ${n}\n---\n` })
const plain = (n: number) => ({ name: `task-${n}.md`, text: `---\ntitle: Task ${n}\nstatus: ready\n---\nBody\n` })
const prose = (n: number) => ({ name: `note-${n}.md`, text: `---\ntitle: "broken ${n}\n---\n` })
const dir = (path: string, samples: { name: string; text: string }[], extra: string[] = []): DirSample => ({
  path,
  md: [...samples.map((s) => s.name), ...extra],
  samples
})

test('ranks Kanso folders, then mostly to-dos, then .kanso/todos, then the rest', () => {
  const ranked = rankFolders(
    [
      dir('docs/notes', [plain(1), prose(1), prose(2), prose(3), prose(4)]),
      dir('work/todos', [plain(1), plain(2), plain(3)]),
      dir('work/few', [plain(1)]),
      dir('kanso', [kanso(1), kanso(2)]),
      dir('backlog', [prose(1)])
    ],
    null
  )
  assert.deepEqual(
    ranked.map((s) => s.path),
    ['kanso', 'work/todos', 'work/few', '.kanso/todos', 'docs/notes', 'backlog']
  )
  assert.deepEqual(ranked[3], { path: '.kanso/todos', files: 0, todos: 0, kanso: 0, convert: 0 })
  assert.deepEqual(ranked[0], { path: 'kanso', files: 2, todos: 2, kanso: 2, convert: 0 })
})

test('plain markdown counts only in folders named like to-dos, and front matter ranks first', () => {
  const md = (n: number) => ({ name: `page-${n}.md`, text: `# Page ${n}\n\nSome prose.\n` })
  const five = [1, 2, 3, 4, 5].map(md)
  const ranked = rankFolders([dir('docs', five), dir('todos', five), dir('work/items', [plain(1), plain(2), plain(3)])], null)
  assert.equal(ranked.some((s) => s.path === 'docs'), false)
  assert.deepEqual(ranked.find((s) => s.path === 'todos'), { path: 'todos', files: 5, todos: 5, kanso: 0, convert: 0 })
  assert.deepEqual(ranked.map((s) => s.path), ['work/items', 'todos', '.kanso/todos'])
})

test('counts describe only the files read, and say how many were', () => {
  const valid = Array.from({ length: 19 }, (_, i) => kanso(i + 1))
  const d = dir('.kanso/todos', valid.slice(0, 12), valid.slice(12).map((s) => s.name))
  const s = rankFolders([d], null).find((x) => x.path === '.kanso/todos')
  assert.deepEqual(s, { path: '.kanso/todos', files: 19, todos: 12, kanso: 12, convert: 0, sampled: 12 })
})

test('documents with title/date front matter and prose plans are not offered; status files are', () => {
  const doc = (n: number) => ({ name: `idea-${n}.md`, text: `---\ntitle: Idea ${n}\ndate: 2026-01-0${n}\nauthor: me\n---\nText\n` })
  const plan = (n: number) => ({ name: `plan-${n}.md`, text: `# Plan ${n}\n\nWe will do things.\n` })
  const ranked = rankFolders(
    [dir('docs/brainstorms', [1, 2, 3, 4].map(doc)), dir('docs/plans', [1, 2, 3, 4].map(plan)), dir('work/items', [plain(1), plain(2), plain(3)])],
    null
  )
  assert.equal(ranked.some((s) => s.path === 'docs/brainstorms'), false)
  assert.equal(ranked.some((s) => s.path === 'docs/plans'), false)
  assert.deepEqual(ranked.find((s) => s.path === 'work/items'), { path: 'work/items', files: 3, todos: 3, kanso: 0, convert: 0 })
})

test('in other folders plain files count for converting only beside to-dos, and alone are not offered', () => {
  const idea = { name: 'idea.md', text: '# Idea\n' }
  const ranked = rankFolders([dir('notes', [plain(1), plain(2), idea]), dir('ideas', [idea, { name: 'more.md', text: '# More\n' }])], null)
  assert.deepEqual(ranked.find((s) => s.path === 'notes'), { path: 'notes', files: 3, todos: 2, kanso: 0, convert: 1 })
  assert.equal(ranked.some((s) => s.path === 'ideas'), false)
})

test('README and friends are not counted, and a folder with only them is no candidate', () => {
  const readme = { name: 'README.md', text: '---\ntitle: Readme\n---\n' }
  const ranked = rankFolders([dir('a', [readme, plain(1)]), dir('b', [readme])], null)
  assert.deepEqual(ranked.find((s) => s.path === 'a'), { path: 'a', files: 1, todos: 1, kanso: 0, convert: 0 })
  assert.equal(ranked.some((s) => s.path === 'b'), false)
})

test('at most 8, and the current folder always stays', () => {
  const dirs = Array.from({ length: 12 }, (_, i) => dir(`d${i}`, [plain(1)]))
  assert.equal(rankFolders(dirs, null).length, 8)
  const ranked = rankFolders(dirs, 'd11')
  assert.equal(ranked.length, 8)
  assert.ok(ranked.some((s) => s.path === 'd11'))
  assert.ok(rankFolders(dirs, 'gone/away').some((s) => s.path === 'gone/away'))
})

test('skips .github, node_modules and dot-dirs but keeps .kanso and .agents', () => {
  for (const name of ['.github', 'node_modules', '.git', '.vscode', 'dist']) assert.equal(skipDir(name), true)
  for (const name of ['.kanso', '.agents', 'docs', 'todos']) assert.equal(skipDir(name), false)
})

test('scanTree stops at depth 3, never follows a symlink loop, and skips build folders', async () => {
  const root = await mkdtemp(`${tmpdir()}/kanso-scan-`)
  try {
    const md = '---\ntitle: T\n---\n'
    await mkdir(`${root}/a/b/c/d`, { recursive: true })
    await mkdir(`${root}/node_modules/x`, { recursive: true })
    await mkdir(`${root}/.kanso/todos`, { recursive: true })
    await writeFile(`${root}/top.md`, md)
    await writeFile(`${root}/a/b/c/c.md`, md)
    await writeFile(`${root}/a/b/c/d/d.md`, md)
    await writeFile(`${root}/node_modules/x/x.md`, md)
    await writeFile(`${root}/.kanso/todos/WEB-1.md`, md)
    await symlink(root, `${root}/a/loop`)
    const { dirs, truncated } = await scanTree(root)
    assert.deepEqual(dirs.map((d) => d.path).sort(), ['.kanso/todos', 'a/b/c'])
    assert.equal(truncated, true)
    const shallow = await scanTree(root, { ...SCAN_LIMITS, depth: 5 })
    assert.deepEqual(shallow.dirs.map((d) => d.path).sort(), ['.kanso/todos', 'a/b/c', 'a/b/c/d'])
    assert.equal(shallow.truncated, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('scanTree leaves out the names a folder\'s .kansoignore lists', async () => {
  const root = await mkdtemp(`${tmpdir()}/kanso-ignore-`)
  try {
    await mkdir(`${root}/todos`, { recursive: true })
    await writeFile(`${root}/todos/TODO.md`, '- [ ] a\n- [ ] b\n')
    await writeFile(`${root}/todos/fix-login.md`, '---\ntitle: Fix login\n---\n')
    await writeFile(`${root}/todos/.kansoignore`, '# split\ntodo.md\n')
    const { dirs } = await scanTree(root)
    assert.deepEqual(dirs.map((d) => [d.path, d.md, d.samples.map((s) => s.name)]), [['todos', ['fix-login.md'], ['fix-login.md']]])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a list file counts its items as to-dos, its addressed ones as Kanso, and itself as a list', () => {
  const list = { name: 'todo-list.md', text: '---\nkanso: list\n---\n\n## Ready\n- [ ] WEB-1 One\n- [ ] Two\n\n## Done\n- [x] Three\n' }
  const ranked = rankFolders([dir('work/plan', [list, plain(1), prose(1)]), dir('work/items', [plain(1)])], null)
  assert.deepEqual(ranked.find((s) => s.path === 'work/plan'), { path: 'work/plan', files: 3, todos: 4, kanso: 1, convert: 1, lists: 1 })
  assert.equal(ranked[0].path, 'work/plan')
  assert.equal('lists' in ranked.find((s) => s.path === 'work/items')!, false)
})
