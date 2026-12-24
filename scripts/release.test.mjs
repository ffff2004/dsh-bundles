import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { planRelease, publishRelease } from './release.mjs'
import { alpha, beta, fixture } from './release-fixture.mjs'

const repo = dirname(import.meta.dirname)
const tag = (name, version = '1.0.1') => `${name}@${version}`

test('ordinary main commit and first scope-only setup with an unconsumed changeset do not release', t => {
  const f = fixture(t)
  f.write('notes.txt', 'ordinary commit\n')
  assert.deepEqual(planRelease(f.options(f.commit())).releaseTags, [])
  f.manifest('alpha', '@new-scope/alpha', '1.0.0')
  f.changeset('alpha', ['@new-scope/alpha'])
  const setup = planRelease(f.options(f.commit()))
  assert.equal(setup.isRelease, false)
  assert.throws(() => publishRelease(f.options(setup.releaseRef)), /no valid release diff/u)
  assert.equal(f.remoteTags(), '')
})

test('release derives only changed manifests and consumed changesets from R and its first parent', t => {
  const f = fixture(t)
  const releaseRef = f.release()
  // The working tree and even HEAD may be unrelated to the release being retried.
  f.manifest('beta', beta, '9.0.0')
  const plan = planRelease(f.options(releaseRef))
  assert.equal(plan.isRelease, true)
  assert.equal(plan.releaseRef, releaseRef)
  assert.deepEqual(plan.releaseTags, [tag(alpha)])
  assert.deepEqual(plan.packages.map(pkg => [pkg.name, pkg.previousVersion, pkg.version]), [[alpha, '1.0.0', '1.0.1']])
})

test('first-parent diff detects an actual merge release, not the release branch parent', t => {
  const f = fixture(t)
  f.git('switch', '-c', 'changeset-release/main')
  f.release()
  f.git('switch', 'main')
  f.write('notes.txt', 'main advanced\n')
  f.commit()
  f.git('merge', '--no-ff', '--no-gpg-sign', 'changeset-release/main', '-m', 'Merge release PR')
  const releaseRef = f.git('rev-parse', 'HEAD')
  f.git('update-ref', 'refs/remotes/origin/main', releaseRef)
  assert.deepEqual(planRelease(f.options(releaseRef)).releaseTags, [tag(alpha)])
})

test('unconsumed changeset cannot authorize a version change', t => {
  const f = fixture(t)
  f.manifest('alpha', alpha, '1.0.1')
  assert.throws(() => planRelease(f.options(f.commit())), /no consumed changeset/u)
})

test('an unrelated consumed changeset cannot authorize the bumped bundle', t => {
  const f = fixture(t)
  f.manifest('alpha', alpha, '1.0.1')
  f.consume('beta')
  assert.throws(() => planRelease(f.options(f.commit())), /no consumed changeset.*alpha/u)
})

test('deleted changeset counts as consumed even when a replacement changeset is added', t => {
  const f = fixture(t)
  f.manifest('alpha', alpha, '1.0.1')
  f.consume('alpha')
  f.changeset('future', [alpha])
  assert.deepEqual(planRelease(f.options(f.commit())).releaseTags, [tag(alpha)])
})

for (const version of ['0.9.0', 'not-semver', 'v1.0.1', ' 1.0.1 ']) {
  test(`rejects a non-increasing or invalid version: ${version}`, t => {
    const f = fixture(t)
    f.manifest('alpha', alpha, version)
    f.consume('alpha')
    assert.throws(() => planRelease(f.options(f.commit())), /must increase with valid SemVer/u)
  })
}

test('accepts exact prerelease and build metadata SemVer without stripping it from tags', t => {
  const f = fixture(t)
  f.manifest('alpha', alpha, '1.1.0-beta.1+build.7')
  f.consume('alpha')
  assert.deepEqual(planRelease(f.options(f.commit())).releaseTags, [tag(alpha, '1.1.0-beta.1+build.7')])
})

test('rejects a simultaneous rename/version bump and a non-private release', t => {
  const f = fixture(t)
  f.manifest('alpha', '@new-scope/alpha', '1.0.1')
  assert.throws(() => planRelease(f.options(f.commit())), /Cannot rename and release/u)
  f.manifest('alpha', '@new-scope/alpha', '1.0.2', { private: false })
  f.changeset('new-name', ['@new-scope/alpha'])
  f.commit()
  f.manifest('alpha', '@new-scope/alpha', '1.0.3', { private: false })
  f.consume('new-name')
  assert.throws(() => planRelease(f.options(f.commit())), /must remain private/u)
})

test('rejects a bundle name outside the market scope before writing tags', t => {
  const f = fixture(t)
  f.manifest('beta', '@local/dsh-beta', '1.0.0')
  f.changeset('beta', ['@local/dsh-beta'])
  f.commit()
  f.manifest('beta', '@local/dsh-beta', '1.0.1')
  f.consume('beta')
  assert.throws(() => planRelease(f.options(f.commit())), /outside @ffff2004-dsh-packages\//u)
  assert.equal(f.remoteTags(), '')
})

test('retry rejects an arbitrary side-branch ref even when it contains a valid release diff', t => {
  const f = fixture(t)
  const ref = f.release()
  f.git('update-ref', 'refs/remotes/origin/main', f.initial)
  assert.throws(() => planRelease(f.options(ref)), /ancestor of trusted main/u)
})

test('rejects missing and option-like release refs', t => {
  const f = fixture(t)
  assert.throws(() => planRelease(f.options(undefined)), /release-ref is required/u)
  assert.throws(() => planRelease(f.options('--all')), /rev-parse failed/u)
})

test('publishes all this release tags at R atomically, without local tags or npm', t => {
  const f = fixture(t)
  const ref = f.release([alpha, beta])
  const result = publishRelease(f.options(ref))
  assert.deepEqual(result.releaseTags, [tag(alpha), tag(beta)])
  assert.equal(f.remoteTags(), `${ref}\trefs/tags/${tag(alpha)}\n${ref}\trefs/tags/${tag(beta)}`)
  assert.equal(f.git('tag', '--list'), '')
})

test('already-published tags at R are idempotent, including annotated tags', t => {
  const f = fixture(t)
  const ref = f.release([alpha, beta])
  f.git('tag', '-a', tag(alpha), ref, '-m', 'existing annotated tag')
  f.git('push', 'origin', `refs/tags/${tag(alpha)}`)
  publishRelease(f.options(ref))
  const before = f.remoteTags()
  publishRelease(f.options(ref))
  assert.equal(f.remoteTags(), before)
  assert.match(before, new RegExp(`${ref}\\trefs/tags/${tag(beta)}`, 'u'))
})

test('a conflicting later tag aborts the whole batch before any tag write', t => {
  const f = fixture(t)
  const ref = f.release([alpha, beta])
  f.git('push', 'origin', `${f.initial}:refs/tags/${tag(beta)}`)
  const before = f.remoteTags()
  assert.throws(() => publishRelease(f.options(ref)), /already points to another commit/u)
  assert.equal(f.remoteTags(), before)
  assert.equal(f.git('tag', '--list'), '')
})

test('server rejection leaves no partial tags because publication is one atomic push', t => {
  const f = fixture(t)
  const ref = f.release([alpha, beta])
  // Local bare Git is the only remote used by the tests. No network writes.
  f.git('--git-dir', f.remote, 'config', 'receive.denyCurrentBranch', 'refuse')
  const hook = join(f.remote, 'hooks', 'update')
  writeFileSync(hook, `#!/bin/sh\ncase "$1" in *beta*) exit 1 ;; esac\nexit 0\n`, { mode: 0o755 })
  assert.throws(() => publishRelease(f.options(ref)), /push failed/u)
  assert.equal(f.remoteTags(), '')
})

test('a later release never backfills old or unrelated package tags', t => {
  const f = fixture(t)
  const oldRelease = f.release()
  // Deliberately do not tag the old alpha release.
  const current = f.release([beta])
  const result = publishRelease(f.options(current))
  assert.deepEqual(result.releaseTags, [tag(beta)])
  assert.equal(f.remoteTags(), `${current}\trefs/tags/${tag(beta)}`)
  // An explicit ancestor retry is permitted, but still limited to that commit's diff.
  assert.deepEqual(planRelease(f.options(oldRelease)).releaseTags, [tag(alpha)])
})

test('CLI emits safe JSON outputs and rejects a nonrelease manual-publish attempt', t => {
  const f = fixture(t)
  const output = join(f.cwd, 'github-output')
  const ref = f.release()
  const args = [join(repo, 'scripts/release.mjs'), 'plan', '--release-ref', ref]
  const result = spawnSync(process.execPath, args, { cwd: f.cwd, encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: output } })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout).releaseTags, [tag(alpha)])
  assert.equal(readFileSync(output, 'utf8'), `is-release=true\nrelease-ref=${ref}\nrelease-tags=${JSON.stringify([tag(alpha)])}\n`)
  const invalid = spawnSync(process.execPath, [args[0], 'publish', '--release-ref', f.initial], { cwd: f.cwd, encoding: 'utf8' })
  assert.equal(invalid.status, 1)
  assert.match(invalid.stderr, /no valid release diff/u)
})
