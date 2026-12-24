import assert from 'node:assert/strict'
import test from 'node:test'
import { fixture } from './dsh-source-fixture.mjs'

test('checks annotated tags independently of HEAD and accumulates migration diagnostics', t => {
  const { run, write, old } = fixture(t)
  run(0)
  run(0, '--tag', old.tag, '--bundle', 'demo')
  write('example/reference.md', '`packages/tool/missing.ts`')
  const errors = run(1, '--target')
  for (const text of ['engines.dsh', 'devDependencies', 'patch.yml', 'packages/tool/missing.ts', 'dsh-llm#read unclassified']) assert.ok(errors.includes(text), errors)
  assert.match(run(1, '--tag', 'dsh-v3.0.0'), /dsh-v3\.0\.0/u)
  assert.match(run(1, '--bundle', 'unknown'), /unknown/u)
  assert.match(run(1, '--target', '--tag', old.tag), /--target/u)
})

test('rejects a tag pointing to a different commit', t => {
  const { run, write, old } = fixture(t)
  write('example/maintenance.yaml', { status: 'active', dsh: { reference: { ...old, commit: 'a'.repeat(40) }, verified: [] } })
  assert.match(run(1), /conflicts with .*maintenance.yaml/u)
})
