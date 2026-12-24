import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

test('check reports both signalled and nonzero groups', { skip: process.platform === 'win32' }, t => {
  const cwd = mkdtempSync(join(tmpdir(), 'check-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  for (const [lint, reason] of [['kill -TERM $$', 'SIGTERM'], ['exit 42', '42']]) {
    const scripts = { lint, 'test:lint': 'true', 'test:release': 'true', 'test:bundles': 'true' }
    writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts }))
    const result = spawnSync(process.execPath, [join(import.meta.dirname, 'check.mjs')], { cwd, encoding: 'utf8' })
    assert.equal(result.status, 1, result.stderr)
    assert.ok(result.stderr.includes(`lint failed (${reason})`), result.stderr)
  }
})
