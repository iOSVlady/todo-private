import { afterEach, assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import { readFile } from 'node:fs/promises'
import { manifestVersion } from './version'
import * as workerModule from './worker'

let worker: TestWorker | undefined
afterEach(async () => {
  await worker?.deactivate()
})

const shipped = async (): Promise<string> => manifestVersion(await readFile('orca-plugin.json', 'utf8')) ?? 'unreadable'

test('version.get answers the version of the shipped orca-plugin.json', async () => {
  worker = await mountWorker(workerModule, { host: mockHost() })
  assert.deepEqual(await worker.request('version.get'), { version: await shipped() })
  assert.deepEqual(worker.refusals, [])
})
