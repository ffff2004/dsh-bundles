import { availableParallelism } from 'node:os'
import { relative } from 'node:path'
import { parseArgs } from 'node:util'
import semver from 'semver'
import { discoverBundles } from '../dependency-policy.mjs'
import { check, readBaseline, version } from '../dsh-baseline.mjs'
import { readMaintenance } from '../maintenance.mjs'

function selectBundles(selectors) {
  const bundles = discoverBundles('.')
  if (!selectors) return bundles
  const selected = new Set()
  for (const selector of selectors) {
    const key = relative('.', selector)
    const matches = bundles.filter(({ manifest, path }) =>
      [manifest.name, manifest.name.split('/').at(-1), path].includes(key))
    check(matches.length === 1, 'Unknown or ambiguous bundle: ' + selector)
    selected.add(matches[0])
  }
  return [...selected]
}

export function plan(args) {
  const { values } = parseArgs({ args, options: {
    'no-browser': { type: 'boolean' },
    jobs: { type: 'string' },
    bundle: { type: 'string', multiple: true },
    tag: { type: 'string', multiple: true },
    target: { type: 'boolean' },
    'include-min': { type: 'boolean' },
    plan: { type: 'boolean' },
    json: { type: 'boolean' },
    help: { type: 'boolean' },
  } })
  const { json = false, plan = false, help = false } = values
  const jobs = values.jobs ?? String(Math.min(5, availableParallelism()))
  check(/^[1-9]\d*$/u.test(jobs) && Number.isSafeInteger(Number(jobs)), '--jobs requires a positive integer')
  const rows = []
  if (help) return { rows, json, plan, help }
  check(!values.target || !values.tag, '--target and --tag are mutually exclusive')
  for (const tag of values.tag ?? []) {
    check(tag.startsWith('dsh-v'), '--tag requires dsh-v<version>')
    version(tag.slice(5), '--tag')
  }

  const tags = new Map()
  const { reference } = readBaseline(tags)
  const overrides = values.target ? [reference.tag] : values.tag
  const bundles = selectBundles(values.bundle)
  const records = readMaintenance(bundles, tags)
  for (const { dir, manifest } of bundles) {
    const { name } = manifest
    const { status, dsh } = records.get(name)
    if (status === 'deprecated') {
      check(!values.bundle, 'Cannot verify deprecated bundle: ' + name)
      continue
    }
    const versions = new Set((overrides ?? [dsh.reference.tag]).map(tag => tag.slice(5)))
    if (values['include-min']) {
      const min = semver.minVersion(manifest.engines.dsh, { includePrerelease: true })
      check(min, name + ': no minimum version for engines.dsh')
      versions.add(min.version)
    }
    for (const version of versions) rows.push({ dir, name, version })
  }
  return { rows, noBrowser: values['no-browser'] ?? false, jobs: Number(jobs), json, plan, help }
}
