import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { parse } from 'yaml'
import { writeBaselineFixture, writePolicy } from './baseline-fixture.mjs'

const baseline = {
  reference: { tag: 'dsh-v1.2.2', commit: 'a'.repeat(40) },
  defaults: { engines: '>=1.2.2 <1.3.0-0' },
}
const repo = dirname(import.meta.dirname)
const script = name => join(import.meta.dirname, `${name}.mjs`)
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-scaffold-'))
  t.after(() => {
    assert.equal(dirname(cwd), tmpdir())
    assert.ok(cwd.startsWith(join(tmpdir(), 'dsh-scaffold-')))
    rmSync(cwd, { recursive: true, force: true })
  })
  const read = file => readFileSync(join(cwd, file), 'utf8')
  const write = (file, value) => writeFileSync(join(cwd, file), value)
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.org', ...args], { cwd, encoding: 'utf8' }).trim()
  git('init', '-q')
  git('config', 'core.hooksPath', '/dev/null')
  git('config', 'commit.gpgSign', 'false')
  git('config', 'tag.gpgSign', 'false')
  git('commit', '-qm', 'baseline', '--allow-empty')
  git('tag', '-a', 'dsh-v1.2.3-rc.1', '-m', 'annotated')
  git('tag', '-a', baseline.reference.tag, '-m', 'conflict')
  mkdirSync(join(cwd, 'docs'))
  writeBaselineFixture(write, baseline)
  writePolicy(cwd, baseline.reference)
  writePolicy(cwd, { tag: 'dsh-v1.2.3-rc.1', commit: git('rev-parse', 'HEAD') })
  write('package.json', '{"name":"tooling","private":true}')
  write('pnpm-workspace.yaml', "packages: ['*']")
  write('README.md', '## Bundle 列表\n\n<!-- sync:catalog -->\n\n<!-- /sync:catalog -->\n')
  write('docs/deprecated-bundles.md', '## 清单\n\n<!-- sync:deprecated -->\n\n<!-- /sync:deprecated -->\n')
  const args = ['--zh-title', '示例', '--zh-description', '示例说明。', '--en-title', 'Example', '--en-description', 'A "sample".']
  function run(status, name, ...extra) {
    const result = spawnSync(process.execPath, [script('new-bundle'), name, ...args, ...extra], {
      cwd, encoding: 'utf8', env: { ...process.env, HOME: cwd },
    })
    assert.ifError(result.error)
    assert.equal(result.status, status, result.stdout + result.stderr)
    return result.stderr
  }
  return { cwd, run, read, commit: git('rev-parse', 'HEAD') }
}

test('Host and Web scaffolds pass repository checks and sync the catalog without claiming runtime verification', async t => {
  const { cwd, run, read, commit } = fixture(t)
  run(0, 'host')
  run(0, 'web', '--client', '--dir', 'source', '--dsh-repo', cwd, '--tag', 'dsh-v1.2.3-rc.1', '--engines', '>=1.2.3-rc.1 <2.0.0-0')
  assert.deepEqual(parse(read('host/maintenance.yaml')).dsh, { reference: baseline.reference, verified: [] })
  assert.equal(JSON.parse(read('host/package.json')).engines.dsh, baseline.defaults.engines)
  assert.equal(JSON.parse(read('source/package.json')).engines.dsh, '>=1.2.3-rc.1 <2.0.0-0')
  assert.equal(existsSync(join(cwd, 'host/client.js')), false)
  assert.equal(JSON.parse(read('host/package.json')).dsh.client, undefined)
  assert.equal(JSON.parse(read('source/package.json')).dsh.client.platform, 'web')
  assert.equal(JSON.parse(read('source/locale/en.json')).meta.description, 'A "sample".')
  assert.deepEqual(parse(read('source/maintenance.yaml')).dsh, { reference: { tag: 'dsh-v1.2.3-rc.1', commit }, verified: [] })
  assert.ok(read('README.md').includes('[web](<source/README.md>) | 示例说明。'))
  assert.ok(read('source/reference.md').includes(commit))
  for (const cli of ['check-bundles', 'check-documentation', 'check-dependencies', 'check-market-scope', 'check-markdown-links']) {
    execFileSync(process.execPath, [script(cli)], { cwd })
  }
  execFileSync(join(repo, 'node_modules/.bin/eslint'), ['--config', join(repo, 'eslint.config.mjs'), '.'], { cwd })
  // A child inheriting NODE_TEST_CONTEXT silently skips nested test discovery.
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  for (const dir of ['host', 'source']) {
    const { default: verify } = await import(join(cwd, dir, 'verify.mjs'))
    await assert.doesNotReject(verify())
    execFileSync(process.execPath, ['--test'], { cwd: join(cwd, dir), env })
  }
})

test('invalid inputs, missing tags, existing paths and duplicate names leave no scaffold or catalog edits', t => {
  const { cwd, run, read } = fixture(t)
  run(0, 'sample')
  const before = read('README.md')
  const manifest = read('sample/package.json')
  assert.match(run(1, 'second', '--dir', 'sample'), /EEXIST/u)
  assert.match(run(1, 'sample', '--dir', 'second'), /duplicate bundle name/u)
  assert.match(run(1, 'second', '--dir', '../escape'), /目录名/u)
  assert.match(run(1, 'second', '--engines', '^2.0.0'), /engines/u)
  assert.match(run(1, 'second', '--engines', 'bad'), /无效的 engines 范围/u)
  assert.match(run(1, 'second', '--tag', 'dsh-v2.0.0'), /dsh\.yaml defaults\.engines/u)
  assert.match(run(1, 'second', '--tag', 'dsh-v1.2.4', '--dsh-repo', cwd), /refs\/tags/u)
  assert.match(run(1, 'second', '--dsh-repo', cwd), /dsh.yaml/u)
  assert.match(run(1, 'second', '--zh-description', 'a|b'), /meta.description/u)
  assert.equal(existsSync(join(cwd, 'second')), false)
  assert.equal(read('sample/package.json'), manifest)
  assert.equal(read('README.md'), before)
})
