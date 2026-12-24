import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const alpha = '@ffff2004-dsh-packages/alpha'
const beta = '@ffff2004-dsh-packages/beta'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-release-'))
  t.after(() => {
    assert.equal(dirname(root), tmpdir())
    assert.ok(root.startsWith(join(tmpdir(), 'dsh-release-')))
    rmSync(root, { recursive: true, force: true })
  })
  const cwd = join(root, 'work')
  const remote = join(root, 'remote.git')
  mkdirSync(cwd)
  function git(...args) {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stderr + result.stdout)
    return result.stdout.trim()
  }
  function write(path, value) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true })
    writeFileSync(join(cwd, path), value)
  }
  function manifest(path, name, version, extra = {}) {
    write(`${path}/package.json`, JSON.stringify({ name, version, private: true, dsh: { bundle: {} }, ...extra }))
  }
  function changeset(file, names) {
    write(`.changeset/${file}.md`, `---\n${names.map(name => `"${name}": patch`).join('\n')}\n---\n\nFixture change.\n`)
  }
  function consume(file) {
    const path = resolve(cwd, '.changeset', `${file}.md`)
    assert.equal(dirname(path), join(cwd, '.changeset'))
    unlinkSync(path)
  }
  function commit(message = 'fixture') {
    git('add', '--all')
    git('commit', '--no-gpg-sign', '--allow-empty', '-m', message)
    const sha = git('rev-parse', 'HEAD')
    git('update-ref', 'refs/remotes/origin/main', sha)
    return sha
  }
  git('init', '--initial-branch=main')
  git('config', 'user.email', 'fixture@example.invalid')
  git('config', 'user.name', 'Release fixture')
  git('config', 'core.hooksPath', '/dev/null')
  git('config', 'tag.gpgSign', 'false')
  git('init', '--bare', remote)
  git('remote', 'add', 'origin', remote)
  write('package.json', JSON.stringify({ name: 'tooling', private: true }))
  manifest('alpha', alpha, '1.0.0')
  manifest('beta', beta, '1.0.0')
  changeset('alpha', [alpha])
  changeset('beta', [beta])
  const initial = commit('initial')
  const options = releaseRef => ({ cwd, releaseRef })
  function release(names = [alpha]) {
    for (const name of names) {
      const path = name === alpha ? 'alpha' : 'beta'
      manifest(path, name, '1.0.1')
      consume(path)
    }
    return commit('release')
  }
  const remoteTags = () => git('ls-remote', '--tags', 'origin')
  return { cwd, remote, git, write, manifest, changeset, consume, commit, initial, options, release, remoteTags }
}

export { alpha, beta, fixture }
