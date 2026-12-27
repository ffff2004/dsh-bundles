import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import test from 'node:test'
import { fixture } from './dsh-source-fixture.mjs'

test('offline snapshots are reproducible and check:dsh detects edited policy data', t => {
  const { run, write, sync, cwd, old } = fixture(t)
  const file = 'scripts/dsh-policies/' + old.tag + '.json'
  const original = readFileSync(join(cwd, file), 'utf8')
  assert.deepEqual(JSON.parse(original).platformModules, ['web-1.0.0'])
  for (const patch of [{ duplicateSafePackages: [] }, { platformModules: [] }]) {
    write(file, { ...JSON.parse(original), ...patch })
    assert.match(run(1), /sync:dsh-policy/u)
  }
  sync()
  assert.equal(readFileSync(join(cwd, file), 'utf8'), original)
  run(0)
})

test('sync rejects executable policy fields before updating any snapshots', t => {
  const { write, sync, cwd, git } = fixture(t)
  write('.git-fixture/scripts/package-dependency-policy.ts', `
    export const PACKAGE_DEPENDENCY_POLICY = {
      duplicateSafePackages: makeList(),
      safeHostDependencyExports: {},
      peerRequiredHostExports: {},
    }
  `)
  git('add', 'scripts/package-dependency-policy.ts')
  git('commit', '-qm', 'unsupported policy')
  git('tag', '-a', 'dsh-v3.0.0', '-m', 'unsupported policy')
  const reference = { tag: 'dsh-v3.0.0', commit: git('rev-parse', 'HEAD') }
  write('example/maintenance.yaml', { status: 'active', dsh: { reference, verified: [] } })
  write('example/package.json', { ...JSON.parse(readFileSync(join(cwd, 'example/package.json'), 'utf8')),
    devDependencies: { '@deepseek-ai/dsh-tool-old': '3.0.0' }, engines: { dsh: '^3.0.0' } })
  const file = 'scripts/dsh-policies/dsh-v2.0.0.json'
  write(file, 'preserve')
  assert.throws(sync, /expected policy array literal/u)
  assert.equal(readFileSync(join(cwd, file), 'utf8'), 'preserve')
})

test('snapshots reject blank names and non-host specifiers', t => {
  const { run, write, cwd, old } = fixture(t)
  const file = 'scripts/dsh-policies/' + old.tag + '.json'
  const original = JSON.parse(readFileSync(join(cwd, file), 'utf8'))
  for (const [patch, pattern] of [
    [{ platformModules: ['react', 'react'] }, /expected unique policy strings/u],
    [{ duplicateSafePackages: ['   '] }, /expected unique policy strings/u],
    [{ safeHostDependencyExports: { '': ['x'] } }, /invalid policy specifier/u],
    [{ peerRequiredHostExports: { lodash: ['x'] } }, /invalid policy specifier/u],
  ]) {
    write(file, { ...original, ...patch })
    assert.match(run(1), pattern)
  }
})

test('sync command reports usage for --help', () => {
  const result = spawnSync(process.execPath, [join(import.meta.dirname, 'sync-dsh-policy.mjs'), '--help'], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /pnpm sync:dsh-policy/u)
})
