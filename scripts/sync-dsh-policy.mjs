import { execFileSync } from 'node:child_process'
import { globSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { discoverBundles } from './dependency-policy.mjs'
import { readBaseline } from './dsh-baseline.mjs'
import { readMaintenance } from './maintenance.mjs'
import { policyPath, readPolicy, upstreamPolicy } from './dsh-policy.mjs'

try {
  const { values } = parseArgs({ options: {
    'dsh-repo': { type: 'string', default: join(homedir(), 'repos/deepseek-harness') },
  } })
  const repo = values['dsh-repo']
  const tags = new Map()
  readBaseline(tags)
  readMaintenance(discoverBundles('.'), tags)
  const outputs = new Map()
  for (const [tag, { commit }] of tags) {
    const actual = execFileSync('git', ['--no-lazy-fetch', '-C', repo, 'rev-parse', '--verify', 'refs/tags/' + tag + '^{commit}'],
      { encoding: 'utf8' }).trim()
    if (actual !== commit) throw new Error(`${tag}: expected ${commit}, got ${actual}`)
    outputs.set(policyPath('.', tag), JSON.stringify(upstreamPolicy(repo, tag, commit), null, 2) + '\n')
  }
  const obsolete = globSync('scripts/dsh-policies/dsh-v*.json').filter(path => !outputs.has(path))
  for (const path of obsolete) {
    const reference = JSON.parse(readFileSync(path, 'utf8'))
    if (policyPath('.', reference.tag) !== path) throw new Error(path + ': unexpected snapshot name')
    readPolicy('.', reference)
  }
  for (const [path, content] of outputs) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
    console.log(path)
  }
  for (const path of obsolete) {
    unlinkSync(path)
    console.log('Removed ' + path)
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
