import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import { assigneeNamed, joinBots, parseAssignee } from './bots'
import { setImagesDir } from './review'
import { parseTodos, progressNow, unanswered, type Todo } from './model'
import { etaHtml, minutesText } from './ui/view'
import { setRunner } from './sync'
import * as workerModule from './worker'

let worker: TestWorker | undefined
afterEach(async () => {
  await worker?.deactivate()
  worker = undefined
  setRunner(null)
})

const ROWS = { result: { bots: [{ id: 'b-1', name: 'Bob', paused: false }, { id: 'far', name: 'Elsewhere' }] } }

test('a bot takes its picture from its own file; one on another computer is left out', () => {
  assert.deepEqual(joinBots(ROWS, [null, { id: 'b-1', avatar: 'mascot:O1', avatarColor: '#f4c4cf' }]), [{ id: 'b-1', name: 'Bob', avatar: 'O1', color: '#f4c4cf', paused: false }])
  assert.equal(joinBots(ROWS, [{ id: 'b-1', avatar: 'upload:x' }])[0].avatar, null)
  assert.deepEqual(joinBots(null, []), [])
})

test('an assignee is the owner or a bot', () => {
  const bots = joinBots(ROWS, [{ id: 'b-1' }])
  assert.equal(assigneeNamed('bot:bob', bots), 'bot:b-1')
  assert.equal(assigneeNamed('Nobody', bots), null)
  assert.equal(parseAssignee('bot:--x y'), null)
  assert.equal(parseTodos([{ id: 'a', title: 'x' }])[0].assignee, null)
})

test('assigning stores it, and handing off writes the to-do into the bot’s own chat', async () => {
  const home = await mkdtemp(join(tmpdir(), 'bots-'))
  await mkdir(join(home, 'bob'), { recursive: true })
  await writeFile(join(home, 'bob', 'bot.json'), JSON.stringify({ id: 'b-1', avatar: 'mascot:O1' }))
  workerModule.setBotsHome(home)
  const sent: string[][] = []
  setRunner(async (args) => {
    if (args[1] === 'list') return JSON.stringify({ ok: true, ...ROWS })
    if (args[1] === 'chats') return JSON.stringify({ ok: true, result: { chats: [{ id: 'old', home: true, closed: true }, { id: 'c1', home: true, closed: false }] } })
    sent.push(args)
    return JSON.stringify({ ok: true, result: {} })
  })
  worker = await mountWorker(workerModule, { host: mockHost({}) })
  const todo = (await worker.request('todos.add', { text: 'Fix login' })) as Todo
  await assert.rejects(worker.request('todos.handOff', { id: todo.id }), /assign/)
  assert.equal(((await worker.request('todos.update', { id: todo.id, assignee: 'Bob' })) as Todo).assignee, 'bot:b-1')
  assert.equal(sent.length, 0, 'assigning alone sends nothing')
  await assert.rejects(worker.request('todos.update', { id: todo.id, assignee: 'Zed' }), /no bot Zed/)
  assert.deepEqual(await worker.request('todos.handOff', { id: todo.id }), { bot: 'Bob' })
  assert.equal(sent.length, 1)
  assert.equal(sent[0][3], 'orca_session_id:c1')
  assert.match(sent[0][5], /Fix login/)
  assert.equal(((await worker.request('todos.update', { id: todo.id, assignee: null })) as Todo).assignee, null)
})

test('a to-do nobody has goes to the bot whose agent takes it; one with an assignee keeps it', async () => {
  const ps = { ok: true, result: { worktrees: [{ worktreeId: 'x', identity: { key: 'wt2:1' }, bot: 'Bob' }, { worktreeId: 'y', identity: { key: 'wt2:2' }, bot: null }] } }
  setRunner(async (args) => JSON.stringify(args[0] === 'worktree' ? ps : { ok: true, result: {} }))
  worker = await mountWorker(workerModule, { host: mockHost({ storage: { bots: [{ id: 'b-1', name: 'Bob', avatar: 'O1', color: null, paused: false }] } }) })
  const take = async (data: Record<string, string>, workspaceId: string) => {
    const t = (await worker!.request('todos.add', data)) as Todo
    return ((await worker!.request('sync.link', { id: t.id, session: { workspaceId, agent: 'claude', state: 'working' } })) as Todo).assignee
  }
  assert.equal(await take({ text: 'Free' }, 'identity:wt2:1'), 'bot:b-1')
  assert.equal(await take({ text: 'Mine', assignee: 'me' }, 'identity:wt2:1'), 'me')
  assert.equal(await take({ text: 'Not a bot’s' }, 'identity:wt2:2'), null)
})

test('a bot’s comment waits for an answer until the owner writes or settles it; the owner’s goes to the bot', async () => {
  const home = await mkdtemp(join(tmpdir(), 'bots-'))
  await mkdir(join(home, 'bob'), { recursive: true })
  await writeFile(join(home, 'bob', 'bot.json'), JSON.stringify({ id: 'b-1', avatar: 'mascot:O1' }))
  workerModule.setBotsHome(home)
  const sent: string[] = []
  let chat = true
  setRunner(async (args) => {
    if (args[1] === 'list') return JSON.stringify({ ok: true, ...ROWS })
    if (args[1] === 'chats') return JSON.stringify({ ok: true, result: { chats: chat ? [{ id: 'c1', home: true, closed: false }] : [] } })
    sent.push(args[5])
    return JSON.stringify({ ok: true, result: {} })
  })
  worker = await mountWorker(workerModule, { host: mockHost({}) })
  const request = worker.request
  const { id } = (await request('todos.add', { text: 'Fix login', assignee: 'Bob' })) as Todo
  const say = async (data: Record<string, string | boolean>) => (await request('comments.add', { id, ...data })) as { todo: Todo; sent: string | null; problem: string | null }
  await assert.rejects(say({ text: 'Who?' }), /author/)
  assert.equal(unanswered((await say({ author: 'Bob', text: 'Working', info: true })).todo), null)
  assert.equal(unanswered((await say({ author: 'Bob', text: 'Which one?' })).todo)?.text, 'Which one?')
  assert.equal(unanswered((await say({ author: 'Bob', text: 'Still at it', info: true })).todo)?.text, 'Which one?', 'news does not hide a question')
  assert.equal(sent.length, 0, 'a bot is not told its own comment')
  const mine = await say({ author: 'me', text: 'The first' })
  assert.equal(mine.sent, 'Bob')
  assert.equal(unanswered(mine.todo), null)
  assert.match(sent[0], /The first[\s\S]*comments\.add/)
  await say({ author: 'Bob', text: 'Sure?' })
  assert.equal(unanswered((await request('comments.settle', { id })) as Todo), null)
  chat = false
  const kept = await say({ author: 'me', text: 'Hello?' })
  assert.match(kept.problem ?? '', /no open chat/)
  assert.equal(kept.todo.comments.at(-1)?.text, 'Hello?')
  chat = true
  const before = sent.length
  const copied = await say({ author: 'me', via: 'chat', text: 'From the phone' })
  assert.equal(copied.sent, null, 'words copied from a chat are not sent back')
  assert.equal(copied.todo.comments.at(-1)?.via, 'chat')
  assert.equal(unanswered(copied.todo), null, 'they answer the question')
  assert.equal(sent.length, before)
  await assert.rejects(say({ author: 'Bob', via: 'chat', text: 'x' }), /via/)

  const own = (await request('todos.add', { text: 'Buy milk', assignee: 'me' })) as Todo
  chat = true
  const note = (await request('comments.add', { id: own.id, author: 'me', text: 'Note to self' })) as { sent: string | null }
  assert.equal(note.sent, null, 'a comment on the owner\'s own card stays with the owner')
})

test('a bot shows before and after with the steps; pictures are kept as small copies', async () => {
  setImagesDir(await mkdtemp(join(tmpdir(), 'images-')))
  worker = await mountWorker(workerModule, { host: mockHost({ storage: { bots: [{ id: 'b-1', name: 'Bob', avatar: 'O1', color: null, paused: false }] } }) })
  const request = worker.request
  const { id } = (await request('todos.add', { text: 'Fix login' })) as Todo
  const pairs = [{ title: 'Step 6', before: { text: '120 г' }, after: { image: new URL('./ui/avatars/O1.webp', import.meta.url).pathname } }]
  const { review } = (await request('review.set', { id, author: 'Bob', pairs, test: '1. Open', repro: '1. See' })) as Todo
  assert.equal(review?.by, 'bot:b-1')
  assert.deepEqual(review?.pairs[0].before, { text: '120 г' })
  const image = (review?.pairs[0].after as { image: string }).image
  assert.match(((await request('review.image', { image })) as { src: string }).src, /^data:image\/jpeg;base64,\/9j/)
  await assert.rejects(request('review.image', { image: '../../etc' }), /gone/)
  await assert.rejects(request('review.set', { id, author: 'Bob', pairs: [{ after: { image: '/none.png' } }] }), /no such image/)
  await assert.rejects(request('review.set', { id, author: 'Bob', pairs: [{ title: 'x' }] }), /needs before/)
  assert.ok(((await request('todos.list')) as Todo[])[0].review, 'a refused one keeps what was there')
  assert.equal(((await request('review.set', { id, author: 'Bob' })) as Todo).review, null)
  const pasted = (await request('comments.image', { image: ((await request('review.image', { image })) as { src: string }).src })) as { image: string }
  const said = (await request('comments.add', { id, author: 'me', images: [pasted.image] })) as { todo: Todo }
  assert.deepEqual(said.todo.comments.at(-1)?.images, [pasted.image])
  await assert.rejects(request('comments.image', { image: 'data:image/png;base64,iVBOR' }), /JPEG/)
  const whole = ((await request('review.image', { image })) as { src: string }).src
  const half = Math.ceil(whole.length / 2)
  assert.deepEqual(await request('comments.imagePart', { upload: 'up-1', index: 1, total: 2, data: whole.slice(half) }), { image: null })
  const joined = (await request('comments.imagePart', { upload: 'up-1', index: 0, total: 2, data: whole.slice(0, half) })) as { image: string }
  assert.ok(joined.image, 'the parts make one picture')
  await assert.rejects(request('comments.imagePart', { upload: 'up-2', index: 0, total: 1, data: 'x'.repeat(64_001) }), /64000/)
  await assert.rejects(request('comments.add', { id, author: 'me', images: ['nope-123'] }), /no picture/)
  await assert.rejects(request('comments.add', { id, author: 'me', text: ' ' }), /text/)
})

test('a bot reports how far it is; the card counts the time down', async () => {
  worker = await mountWorker(workerModule, { host: mockHost({ storage: { bots: [{ id: 'b-1', name: 'Bob', avatar: 'O1', color: null, paused: false }] } }) })
  const request = worker.request
  const { id } = (await request('todos.add', { text: 'Fix login' })) as Todo
  await assert.rejects(request('progress.set', { id, author: 'Bob' }), /percent/)
  await assert.rejects(request('progress.set', { id, author: 'Bob', percent: 140 }), /0 to 100/)
  const t = (await request('progress.set', { id, author: 'Bob', percent: 40, left: 30, step: 'Writing tests' })) as Todo
  assert.equal(t.status, 'ready', 'a report does not move the card')
  await request('todos.update', { id, status: 'doing' })
  assert.equal(t.progress?.percent, 40)
  const now = (t.progress?.at ?? 0) + 10 * 60_000
  const shown = progressNow(t.progress!, now)
  assert.equal(Math.round(shown.left ?? 0), 20, 'the bot guess counts down')
  const html = etaHtml({ ...t, status: 'doing' }, now)
  assert.match(html, /40%[\s\S]*~20 min left[\s\S]*Writing tests/)
  assert.match(etaHtml({ ...t, status: 'doing' }, now + 40 * 60_000), /20 min over/)
  const moved = (await request('todos.update', { id, status: 'review' })) as Todo
  assert.equal(etaHtml(moved, now), '', 'only shown while in progress')
})

test('without a guess the pace of the reports gives the time left', () => {
  const p = { percent: 50, step: '', left: null, at: 60 * 60_000, startedAt: 0, marks: [{ at: 30 * 60_000, percent: 25 }, { at: 60 * 60_000, percent: 50 }] }
  assert.equal(Math.round(progressNow(p, 60 * 60_000).left ?? 0), 60)
  assert.equal(progressNow({ ...p, percent: null, marks: [] }, 0, { done: 1, total: 4 }).percent, 25, 'else the checklist')
  assert.equal(minutesText(125), '2 h 5 min')
})

test('the New to-do page saves its title as written, with description and fields', async () => {
  worker = await mountWorker(workerModule, { host: mockHost({ storage: { bots: [{ id: 'b-1', name: 'Bob', avatar: 'O1', color: null, paused: false }] } }) })
  const t = (await worker.request('todos.add', { title: 'Fix #3 !high +web', description: 'Steps\n- [ ] one', status: 'backlog', priority: 'high', tags: ['#UI', 'ui', 'ціни'], assignee: 'Bob', project: 'numo' })) as Todo
  assert.equal(t.title, 'Fix #3 !high +web')
  assert.equal(t.description, 'Steps\n- [ ] one')
  assert.deepEqual([t.status, t.priority, t.assignee, t.project], ['backlog', 'high', 'bot:b-1', 'numo'])
  assert.deepEqual(t.tags, ['ui', 'ціни'])
  await assert.rejects(worker.request('todos.add', { title: '  ' }), /title/)
})
