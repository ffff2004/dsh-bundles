import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

function fixture(t, scripts) {
  const cwd = mkdtempSync(join(tmpdir(), 'check-'))
  t.after(() => {
    assert.equal(dirname(cwd), tmpdir())
    assert.ok(cwd.startsWith(join(tmpdir(), 'check-')))
    rmSync(cwd, { recursive: true, force: true })
  })
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts }))
  return spawnSync(process.execPath, [join(import.meta.dirname, 'check.mjs')], { cwd, encoding: 'utf8' })
}
const passing = { lint: 'true', 'test:lint': 'true', 'test:release': 'true', 'test:bundles': 'true' }

test('check succeeds only when every group succeeds', t => {
  const result = fixture(t, passing)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stderr, '')
})

test('check reports both signalled and nonzero groups', { skip: process.platform === 'win32' }, t => {
  for (const [lint, reason] of [['kill -TERM $$', 'SIGTERM'], ['exit 42', '42']]) {
    const result = fixture(t, { ...passing, lint })
    assert.equal(result.status, 1, result.stderr)
    assert.ok(result.stderr.includes(`lint failed (${reason})`), result.stderr)
  }
})

test('check reports every failing group', t => {
  for (const group of Object.keys(passing)) {
    const result = fixture(t, { ...passing, [group]: 'exit 7' })
    assert.equal(result.status, 1, result.stderr)
    assert.ok(result.stderr.includes(`${group} failed (7)`), result.stderr)
  }
})

test('root test groups cover each tooling test exactly once', () => {
  const cwd = dirname(import.meta.dirname)
  const { scripts } = JSON.parse(readFileSync(join(cwd, 'package.json')))
  const files = ['test:lint', 'test:release'].flatMap(group =>
    scripts[group].split(/\s+/u).filter(arg => arg.startsWith('scripts/')).flatMap(pattern => globSync(pattern, { cwd })))
  const expected = ['scripts/**/*.test.js', 'scripts/**/*.test.mjs'].flatMap(pattern => globSync(pattern, { cwd }))
  assert.deepEqual(files.sort(), expected.sort())
})
