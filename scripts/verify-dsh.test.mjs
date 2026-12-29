import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { snapshot } from './verify/prepare.mjs'
import { scenarios } from './verify/scenarios.mjs'

test('a passing report requires a nonempty, completed set of scenarios', async () => {
  const empty = await scenarios(async () => {})
  assert.equal(empty.status, 'unverified')
  const report = await scenarios(async ({ test, workspace }) => {
    await test('workspace', () => assert.equal(workspace, 'fixture'))
    await test('interaction', async () => {})
  }, { workspace: 'fixture' })
  assert.equal(report.status, 'passed')
  assert.deepEqual(report.tests.map(t => t.name), ['workspace', 'interaction'])
})

test('setup interruptions do not imply incompatibility; failed assertions stop the combination', async () => {
  const blocked = await scenarios(async ({ test }) => {
    await test('setup', () => {})
    throw Error('host unavailable')
  })
  assert.equal(blocked.status, 'unverified')
  const failed = await scenarios(async ({ test }) => {
    await test('setup', () => {})
    await test('behavior', () => assert.fail('expected a link'))
    await test('unreachable', () => {})
  })
  assert.equal(failed.status, 'failed')
  assert.deepEqual(failed.tests.map(t => t.status), ['passed', 'failed'])
  assert.match(failed.error, /expected a link/u)
})

test('one Git snapshot captures selected working files without staging, ignored files or later edits', t => {
  const cwd = process.cwd()
  const root = mkdtempDisposableSync(join(tmpdir(), 'verify-snapshot-'))
  t.after(() => { process.chdir(cwd); root.remove() })
  process.chdir(root.path)
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
  git('init', '-q')
  mkdirSync('bundle')
  mkdirSync('scratch')
  writeFileSync('bundle/index.js', 'staged')
  git('add', 'bundle')
  writeFileSync('bundle/index.js', 'current')
  writeFileSync('bundle/verify.mjs', 'new')
  writeFileSync('bundle/local', 'not for distribution')
  writeFileSync('.gitignore', 'local\n')
  writeFileSync('unrelated', 'other')
  const { src, commit } = snapshot(join(root.path, 'scratch'), [{ dir: join(root.path, 'bundle') }])
  writeFileSync('bundle/index.js', 'later')
  assert.equal(git('show', ':bundle/index.js'), 'staged')
  assert.equal(git('-C', src, 'show', commit + ':bundle/index.js'), 'current')
  assert.equal(git('-C', src, 'ls-tree', '-r', '--name-only', commit), 'bundle/index.js\nbundle/verify.mjs')
})
