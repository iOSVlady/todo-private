import { assert, test } from 'orca/testing'
import { describeLink } from './links'

test('GitHub repos, issues, pull requests, commits and files', () => {
  const gh = 'https://github.com/acme/web'
  assert.deepEqual(describeLink(gh), { kind: 'repo', label: 'acme/web', short: 'web' })
  assert.deepEqual(describeLink(`${gh}/issues/42`), { kind: 'issue', label: 'acme/web#42', short: 'web#42' })
  assert.deepEqual(describeLink(`${gh}/pull/7/files`), { kind: 'pr', label: 'acme/web#7', short: 'web#7' })
  assert.deepEqual(describeLink(`${gh}/commit/0123456789abcdef`), { kind: 'commit', label: 'acme/web@0123456', short: '0123456' })
  assert.deepEqual(describeLink(`${gh}/blob/main/src/app.ts`), { kind: 'file', label: 'acme/web/src/app.ts', short: 'app.ts' })
  assert.equal(describeLink(`${gh}/tree/dev`).kind, 'repo')
})

test('GitLab merge requests and issues, Linear issues, other pages', () => {
  const gl = 'https://gitlab.com/group/sub/app'
  assert.deepEqual(describeLink(gl), { kind: 'repo', label: 'group/sub/app', short: 'app' })
  assert.deepEqual(describeLink(`${gl}/-/merge_requests/5`), { kind: 'pr', label: 'group/sub/app!5', short: 'app!5' })
  assert.deepEqual(describeLink(`${gl}/-/issues/9`), { kind: 'issue', label: 'group/sub/app#9', short: 'app#9' })
  assert.deepEqual(describeLink('https://linear.app/acme/issue/ENG-12/fix-login'), { kind: 'issue', label: 'ENG-12', short: 'ENG-12' })
  assert.deepEqual(describeLink('https://www.docs.dev/guide/'), { kind: 'link', label: 'docs.dev/guide', short: 'docs.dev' })
})
