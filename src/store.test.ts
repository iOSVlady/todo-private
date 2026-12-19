import type { JsonValue } from 'orca'
import { assert, test } from 'orca/testing'
import { coalesceReload, PART_BYTES, readChunked, writeChunked, type Storage } from './store'

/** A promise and its resolver, for gating a reload without real-time waits (lib is ES2022: no `Promise.withResolvers`). */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((resolveIt) => {
    resolve = resolveIt
  })
  return { promise, resolve }
}

const fake = (): { storage: Storage; data: Map<string, JsonValue> } => {
  const data = new Map<string, JsonValue>()
  return {
    data,
    storage: {
      get: async (key) => data.get(key) ?? null,
      set: async (key, value) => {
        data.set(key, value)
      },
      delete: async (key) => {
        data.delete(key)
      },
      keys: async () => [...data.keys()]
    }
  }
}

const gen = (time: number): string => `${time.toString(36)}-test`

test('a ~600 KB list round-trips across parts, each under the part size', async () => {
  const { storage, data } = fake()
  const items = Array.from({ length: 60 }, (_, i) => ({ id: `t${i}`, title: `${i} ${'x'.repeat(10_000)}` }))
  await writeChunked(storage, 'todos', items)
  assert.deepEqual(await readChunked(storage, 'todos'), items)
  const index = data.get('todos')
  assert.ok(typeof index === 'object' && index !== null && !Array.isArray(index))
  assert.equal('chunked' in index ? index.chunked : undefined, 1)
  const parts = [...data.keys()].filter((key) => key.startsWith('todos.'))
  assert.ok(parts.length > 1, '600 KB needs several parts')
  for (const key of parts) assert.ok(JSON.stringify(data.get(key)).length <= PART_BYTES, `${key} fits`)
})

test('a legacy plain array is read as it is', async () => {
  const { storage, data } = fake()
  const todos = [{ id: 'a', title: 'Fix login' }]
  data.set('todos', todos)
  assert.deepEqual(await readChunked(storage, 'todos'), todos)
  assert.equal(await readChunked(storage, 'notes'), null)
})

test('an interrupted write leaves the previous generation readable', async () => {
  const { storage, data } = fake()
  const old = [{ id: 'a', title: 'Old' }]
  await writeChunked(storage, 'todos', old)
  // The new parts landed, the index did not: the old index still points at the complete old generation.
  data.set('todos.zzzz-test.0', [{ id: 'b', title: 'New' }])
  assert.deepEqual(await readChunked(storage, 'todos'), old)
})

test('a missing part falls back to the previous complete generation, else throws', async () => {
  const { storage, data } = fake()
  data.set('todos', { chunked: 1, gen: gen(2000), parts: 2 })
  data.set(`todos.${gen(2000)}.0`, [{ id: 'new' }])
  data.set(`todos.${gen(1000)}.0`, [{ id: 'old' }])
  data.set(`todos.${gen(1000)}.1`, [{ id: 'older' }])
  assert.deepEqual(await readChunked(storage, 'todos'), [{ id: 'old' }, { id: 'older' }])
  data.delete(`todos.${gen(1000)}.0`)
  await assert.rejects(readChunked(storage, 'todos'), /one of its stored parts is missing/)
})

test('writing again removes every part of older generations', async () => {
  const { storage, data } = fake()
  await writeChunked(storage, 'todos', [{ id: 'a' }])
  await writeChunked(storage, 'todos', [{ id: 'b' }])
  const parts = [...data.keys()].filter((key) => key.startsWith('todos.'))
  assert.ok(parts.length > 0)
  const gens = new Set(parts.map((key) => key.split('.')[1]))
  assert.equal(gens.size, 1, 'only the newest generation keeps parts')
  const indices = parts.map((key) => Number(key.split('.')[2])).sort((a, b) => a - b)
  assert.deepEqual(indices, indices.map((_, i) => i))
  const index = data.get('todos')
  assert.ok(typeof index === 'object' && index !== null && !Array.isArray(index))
  assert.equal('gen' in index ? index.gen : undefined, [...gens][0])
})

test('a reload runs one at a time, queues just one more, and swallows failures', async () => {
  const held = deferred()
  const twice = deferred()
  let active = 0
  let peak = 0
  let runs = 0
  const reload = coalesceReload(async () => {
    runs++
    active++
    peak = Math.max(peak, active)
    if (runs === 1) await held.promise
    active--
    if (runs === 2) twice.resolve()
  })
  reload()
  reload()
  reload()
  await Promise.resolve()
  assert.deepEqual([runs, peak], [1, 1], 'a run in flight keeps the changes waiting')
  held.resolve()
  await twice.promise
  assert.deepEqual([runs, peak], [2, 1], 'one queued run, never two at once')

  // A failure is reported once per run, the queue still runs, and nothing rejects.
  const failedTwice = deferred()
  let failed = 0
  let tries = 0
  const failing = coalesceReload(
    async () => {
      tries++
      throw new Error('Too many requests.')
    },
    () => {
      failed++
      if (failed === 2) failedTwice.resolve()
    }
  )
  failing()
  failing()
  await failedTwice.promise
  assert.deepEqual([tries, failed], [2, 2])

  // The default failure handler is quiet: the rejection is caught, not left unhandled.
  const quiet = coalesceReload(async () => {
    throw new Error('Too many requests.')
  })
  quiet()
  await Promise.resolve()
})

test('one item over a part is refused with a message saying which', async () => {
  const { storage } = fake()
  await assert.rejects(writeChunked(storage, 'notes', [{ id: 'a', body: 'x'.repeat(PART_BYTES + 10) }]), (error: unknown) => {
    return error instanceof Error && /One notes item is \d+ bytes; at most 200000 fit in a part/.test(error.message)
  })
})
