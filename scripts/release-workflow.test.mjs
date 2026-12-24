import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { parse } from 'yaml'
import { fixture } from './release-fixture.mjs'

const repo = dirname(import.meta.dirname)

for (const mode of ['fresh', 'stale', 'redispatch-error', 'remote-error']) {
  test(`Release PR preparation uses only the current main context: ${mode}`, t => {
    const f = fixture(t)
    f.git('push', 'origin', `${f.initial}:refs/heads/main`)
    f.write('new-feature.txt', 'new main content\n')
    const latest = f.commit('newer main')
    f.git('push', 'origin', `${latest}:refs/heads/main`)
    const bin = join(f.cwd, 'bin')
    mkdirSync(bin)
    const log = join(f.cwd, 'refresh-calls')
    const output = join(f.cwd, 'fresh-output')
    writeFileSync(log, '')
    writeFileSync(output, '')
    writeFileSync(join(bin, 'gh'), `#!${process.execPath}
import { appendFileSync } from 'node:fs'
appendFileSync(process.env.GH_CALL_LOG, JSON.stringify(process.argv.slice(2)) + '\\n')
if (process.env.GH_TEST_MODE === 'redispatch-error') process.exit(1)
`, { mode: 0o755 })
    if (mode === 'remote-error') f.git('remote', 'set-url', 'origin', join(f.cwd, 'missing-remote'))
    const workflow = parse(readFileSync(join(repo, '.github/workflows/release.yml'), 'utf8'))
    const gate = workflow.jobs.prepare.steps.find(step => step.id === 'fresh')
    const result = spawnSync('bash', ['-c', gate.run], {
      cwd: f.cwd, encoding: 'utf8', env: {
        ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_REPOSITORY: 'example/repo',
        GITHUB_SHA: mode === 'fresh' ? latest : f.initial, GITHUB_OUTPUT: output,
        GH_CALL_LOG: log, GH_TEST_MODE: mode,
      },
    })
    assert.ifError(result.error)
    const calls = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    const decision = readFileSync(output, 'utf8')
    if (mode === 'fresh') {
      assert.equal(result.status, 0, result.stderr)
      assert.equal(decision, 'current=true\n', 'only the newest context may execute changesets/action')
      assert.deepEqual(calls, [])
    } else if (mode === 'stale') {
      assert.equal(result.status, 0, result.stderr)
      assert.equal(decision, 'current=false\n', 'the old context must not overwrite the newer Release PR')
      assert.deepEqual(calls, [['api', '--method', 'POST', 'repos/example/repo/actions/workflows/release.yml/dispatches', '-f', 'ref=main']])
    } else {
      assert.notEqual(result.status, 0, result.stdout)
      assert.equal(decision, '', 'failures cannot authorize changesets/action')
      assert.equal(calls.length, mode === 'redispatch-error' ? 1 : 0)
    }
  })
}

for (const mode of ['success', 'foreign-pr', 'wrong-base', 'api-error', 'race-before', 'race-after', 'dispatch-error']) {
  test(`explicit PR CI dispatch fails closed: ${mode}`, t => {
    const f = fixture(t)
    const bin = join(f.cwd, 'bin')
    mkdirSync(bin)
    const log = join(f.cwd, 'gh-calls')
    // Execute the real workflow shell against a local gh adapter, never GitHub.
    writeFileSync(join(bin, 'gh'), `#!${process.execPath}
import { appendFileSync, readFileSync } from 'node:fs'
const args = process.argv.slice(2)
appendFileSync(process.env.GH_CALL_LOG, JSON.stringify(args) + '\\n')
const mode = process.env.GH_TEST_MODE
const route = args.find(arg => arg.startsWith('repos/'))
if (mode === 'api-error') process.exit(1)
if (route.endsWith('/pulls/42')) {
  console.log(JSON.stringify({ state: 'open', base: { ref: mode === 'wrong-base' ? 'other' : 'main' }, head: {
    ref: 'changeset-release/main', sha: 'a'.repeat(40), repo: { full_name: mode === 'foreign-pr' ? 'other/repo' : 'example/repo' },
  } }))
} else if (route.includes('/git/ref/heads/')) {
  const calls = readFileSync(process.env.GH_CALL_LOG, 'utf8')
  const count = calls.split('\\n').filter(line => line.includes('/git/ref/heads/')).length
  console.log(mode === 'race-before' || (mode === 'race-after' && count > 1) ? 'b'.repeat(40) : 'a'.repeat(40))
} else if (route.endsWith('/dispatches')) {
  if (mode === 'dispatch-error') process.exit(1)
} else process.exit(2)
`, { mode: 0o755 })
    const workflow = parse(readFileSync(join(repo, '.github/workflows/release.yml'), 'utf8'))
    const dispatch = workflow.jobs.prepare.steps.find(step => step.name === 'Explicitly validate the Release PR branch')
    const result = spawnSync('bash', ['-c', dispatch.run], {
      cwd: f.cwd, encoding: 'utf8', env: {
        ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_REPOSITORY: 'example/repo', PR_NUMBER: '42',
        GH_CALL_LOG: log, GH_TEST_MODE: mode,
      },
    })
    assert.ifError(result.error)
    const calls = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    const dispatched = calls.filter(args => args.some(arg => arg.endsWith('/dispatches')))
    if (mode === 'success') {
      assert.equal(result.status, 0, result.stderr)
      assert.equal(dispatched.length, 1)
      assert.ok(dispatched[0].includes('ref=changeset-release/main'))
      assert.ok(dispatched[0].includes(`inputs[validation-sha]=${'a'.repeat(40)}`))
    } else {
      assert.notEqual(result.status, 0, result.stdout)
      assert.equal(dispatched.length, ['race-after', 'dispatch-error'].includes(mode) ? 1 : 0)
    }
  })
}

test('release workflow gates Changesets and forwards release metadata', () => {
  const workflow = parse(readFileSync(join(repo, '.github/workflows/release.yml'), 'utf8'))
  const prepareSteps = workflow.jobs.prepare.steps
  const gateIndex = prepareSteps.findIndex(step => step.id === 'fresh')
  const actionIndex = prepareSteps.findIndex(step => step.id === 'changesets')
  assert.ok(gateIndex >= 0 && actionIndex > gateIndex, 'Changesets must run after the freshness check')
  const action = prepareSteps[actionIndex]
  assert.equal(action.if, "steps.fresh.outputs.current == 'true'")
  assert.equal(action.with?.publish, undefined, 'Changesets must only prepare the Release PR')

  const dispatch = prepareSteps.find(step => step.name === 'Explicitly validate the Release PR branch')
  assert.equal(dispatch.env.PR_NUMBER, '${{ steps.changesets.outputs.pr-number }}')

  assert.equal(workflow.jobs.market.uses, './.github/workflows/ci.yml')
  assert.equal(workflow.jobs.market.with['release-ref'], '${{ needs.publish.outputs.release-ref }}')
  assert.equal(workflow.jobs.market.with['release-tags'], '${{ needs.publish.outputs.release-tags }}')
})

test('CI and release jobs derive tool versions from the checkout with a Node-only retry fallback', t => {
  const jobs = name => parse(readFileSync(join(repo, '.github/workflows', name + '.yml'), 'utf8')).jobs
  const ciJobs = jobs('ci')
  const ci = ciJobs.test
  const release = jobs('release')
  for (const job of [ci, release.plan, release.prepare, release.publish]) {
    const action = prefix => job.steps.find(step => step.uses?.startsWith(prefix))
    const pnpm = action('pnpm/action-setup@')
    assert.equal(pnpm.with?.version, undefined)
    assert.equal(pnpm.with?.package_json_file ?? 'package.json', 'package.json')
    const node = action('actions/setup-node@').with
    assert.equal(node['node-version'], undefined)
    assert.equal(node['node-version-file'], job === ci ? "${{ steps.retry.outputs.manifest || 'package.json' }}" : 'package.json')
  }
  assert.equal(ciJobs.preflight.outputs['checkout-ref'], '${{ steps.ref.outputs.checkout-ref }}')
  const checkout = ci.steps.find(step => step.uses?.startsWith('actions/checkout@'))
  assert.equal(checkout.with.ref, '${{ needs.preflight.outputs.checkout-ref }}')
  const retry = ci.steps.find(step => step.id === 'retry')
  assert.equal(retry.if, "inputs.release-ref != ''")
  const { cwd, write, commit } = fixture(t)
  const current = JSON.stringify({ engines: { node: '>=26' }, packageManager: 'pnpm@11.0.0' })
  write('package.json', current)
  const sha = commit()
  const temp = join(cwd, 'temp')
  mkdirSync(temp)
  const output = join(temp, 'output')
  for (const engines of [{ node: '>=24' }, undefined]) {
    const historical = JSON.stringify({ engines, packageManager: 'pnpm@10.0.0' })
    write('package.json', historical)
    writeFileSync(output, '')
    const result = spawnSync('bash', ['-e', '-c', retry.run], {
      cwd, encoding: 'utf8', env: {
        ...process.env, RUNNER_TEMP: temp, GITHUB_OUTPUT: output, GITHUB_SHA: sha,
        PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
      },
    })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(readFileSync(join(cwd, 'package.json'), 'utf8'), historical)
    const fallback = join(temp, 'package.json')
    assert.equal(readFileSync(output, 'utf8'), engines ? '' : `manifest=${fallback}\n`)
    if (!engines) assert.equal(readFileSync(fallback, 'utf8').trim(), current)
  }
})
