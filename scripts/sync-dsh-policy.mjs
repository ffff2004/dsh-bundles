import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { discoverBundles } from './dependency-policy.mjs'
import { readBaseline } from './dsh-baseline.mjs'
import { readMaintenance } from './maintenance.mjs'
import { policyPath, upstreamPolicy } from './dsh-policy.mjs'

const usage = 'pnpm sync:dsh-policy [--dsh-repo <path>]'

try {
  const { values } = parseArgs({ options: {
    'dsh-repo': { type: 'string', default: join(homedir(), 'repos/deepseek-harness') },
    help: { type: 'boolean', short: 'h' },
  } })
  if (values.help) {
    console.log(usage)
    process.exit(0)
  }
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
  for (const [path, content] of outputs) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
    console.log(path)
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
