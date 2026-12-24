import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
  write('.git-fixture/packages/llm/package.json', { name: '@deepseek-ai/dsh-llm', version: '1.0.0' })
  function release(version, name) {
    write('.git-fixture/packages/tool/package.json', { name, version, description: '工具' })
    write('.git-fixture/scripts/package-dependency-policy.ts', `
      const safe: readonly string[] = ['@deepseek-ai/dsh-util']
      export const PACKAGE_DEPENDENCY_POLICY = {
        duplicateSafePackages: safe,
        safeHostDependencyExports: { '@deepseek-ai/dsh-llm': ['${version === '1.0.0' ? 'read' : 'write'}'] },
        peerRequiredHostExports: {},
      } as const
      throw new Error('must not execute TypeScript')
    `)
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
    dependencies: { '@deepseek-ai/dsh-llm': '*' },
    devDependencies: { [plugin]: '1.0.0' }, dsh: { bundle: { patch: ['patch.yml'] } },
  })
  for (const lang of ['zh', 'en']) write('example/locale/' + lang + '.json', { meta: { title: 'Example', description: 'Example' } })
  write('example/index.js', "import { read } from '@deepseek-ai/dsh-llm'")
  write('example/README.md', '# Example')
  write('example/reference.md', '`packages/tool/` and `packages/tool/package.json`')
  write('example/patch.yml', [{ insert: [{ name: 'cordis:group', config: [{ name: plugin + '/sub' }] }] }])
  function run(status, ...args) {
    const result = spawnSync(process.execPath, [join(import.meta.dirname, 'check-dsh.mjs'), '--dsh-repo', repo, ...args],
      { cwd, encoding: 'utf8' })
    assert.equal(result.status, status, result.stderr)
    return result.stderr
  }
  const sync = () => execFileSync(process.execPath, [join(import.meta.dirname, 'sync-dsh-policy.mjs'), '--dsh-repo', repo],
    { cwd, stdio: 'pipe' })
  sync()
  return { run, write, old, sync, cwd, git }
}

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

test('offline snapshots are reproducible and check:dsh detects edited policy data', t => {
  const { run, write, sync, cwd, old } = fixture(t)
  const file = 'scripts/dsh-policies/' + old.tag + '.json'
  const original = readFileSync(join(cwd, file), 'utf8')
  write(file, { ...JSON.parse(original), duplicateSafePackages: [] })
  assert.match(run(1), /sync:dsh-policy/u)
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
