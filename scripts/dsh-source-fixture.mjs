import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

export function fixture(t) {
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
  git('config', 'core.hooksPath', '/dev/null')
  git('config', 'commit.gpgSign', 'false')
  git('config', 'tag.gpgSign', 'false')
  write('.git-fixture/packages/llm/package.json', { name: '@deepseek-ai/dsh-llm', version: '1.0.0' })
  write('.git-fixture/packages/loader/package.json', { name: '@deepseek-ai/cordis-plugin-loader', version: '3.0.0' })
  function release(version, name) {
    write('.git-fixture/packages/tool/package.json', { name, version, description: '工具' })
    write('.git-fixture/packages/client/web/src/platform.ts', `export const PLATFORM_MODULES = ['web-${version}'] as const`)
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
