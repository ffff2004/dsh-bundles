import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-source-check-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  function write(file, value) {
    const path = join(cwd, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value))
  }
  const repo = join(cwd, '.git-fixture')
  write('.git-fixture/pnpm-workspace.yaml', { packages: ['packages/*'] })
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args],
    { encoding: 'utf8' }).trim()
  git('init', '-q')
  function release(version, name) {
    write('.git-fixture/packages/tool/package.json', { name, version, description: '工具' })
    git('add', '.')
    git('commit', '-qm', version)
    const tag = 'dsh-v' + version
    git('tag', '-a', tag, '-m', tag)
    return { tag, commit: git('rev-parse', 'HEAD') }
  }
  const plugin = '@deepseek-ai/dsh-tool-old'
  const old = release('1.0.0', plugin)
  const reference = release('2.0.0', '@deepseek-ai/dsh-tool-new')
  write('.git-fixture/packages/tool/package.json', 'dirty')
  write('package.json', { name: 'root' })
  write('pnpm-workspace.yaml', { packages: ['example'] })
  write('dsh.yaml', { reference, defaults: { engines: '^2.0.0' } })
  write('example/maintenance.yaml', { status: 'active', dsh: { reference: old, verified: [] } })
  write('example/package.json', {
    name: '@scope/demo', engines: { dsh: '^1.0.0' }, exports: { './locale/*.json': './locale/*.json' },
    devDependencies: { [plugin]: '1.0.0' }, dsh: { bundle: { patch: ['patch.yml'] } },
  })
  for (const lang of ['zh', 'en']) write('example/locale/' + lang + '.json', { meta: { title: 'Example', description: 'Example' } })
  write('example/README.md', '# Example')
  write('example/reference.md', '`packages/tool/` and `packages/tool/package.json`')
  write('example/patch.yml', [{ insert: [{ name: 'cordis:group', config: [{ name: plugin + '/sub' }] }] }])
  function run(status, ...args) {
    const result = spawnSync(process.execPath, [join(import.meta.dirname, 'check-dsh.mjs'), '--dsh-repo', repo, ...args],
      { cwd, encoding: 'utf8' })
    assert.equal(result.status, status, result.stderr)
    return result.stderr
  }
  return { run, write, old }
}

test('checks annotated tags independently of HEAD and accumulates migration diagnostics', t => {
  const { run, write, old } = fixture(t)
  run(0)
  run(0, '--tag', old.tag, '--bundle', 'demo')
  write('example/reference.md', '`packages/tool/missing.ts`')
  const errors = run(1, '--target')
  for (const text of ['engines.dsh', 'devDependencies', 'patch.yml', 'packages/tool/missing.ts']) assert.ok(errors.includes(text), errors)
  assert.match(run(1, '--tag', 'dsh-v3.0.0'), /dsh-v3\.0\.0/u)
  assert.match(run(1, '--bundle', 'unknown'), /unknown/u)
  assert.match(run(1, '--target', '--tag', old.tag), /--target/u)
})

test('rejects a tag pointing to a different commit', t => {
  const { run, write, old } = fixture(t)
  write('example/maintenance.yaml', { status: 'active', dsh: { reference: { ...old, commit: 'a'.repeat(40) }, verified: [] } })
  assert.match(run(1), /conflicts with .*maintenance.yaml/u)
})
