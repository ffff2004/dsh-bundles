import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { plan } from './verify/plan.mjs'
import { cache, cancel, checkSignal, install, prepareBrowser, run, snapshot, temporary } from './verify/prepare.mjs'

const help = 'pnpm verify:dsh [--bundle <name>]... [--target | --tag dsh-v<version> ...] [--include-min] [--jobs <n>] [--no-browser] [--plan] [--json]'
const scrub = text => text.replace(/(token=|Bearer |api[_-]key[=: ]+)[:\w.-]+/giu, '$1[redacted]')
const readOnly = path => ['--ro-bind', path, path]

// Bind only the workspace test dependencies, not the checkout or the user profile.
async function isolated(row, source, browser, work, { host, env }) {
  const bundle = relative('.', row.dir)
  const modules = join(row.dir, 'node_modules')
  mkdirSync(join(source.src, bundle, 'node_modules'), { recursive: true })
  const args = [
    '--unshare-net', '--unshare-pid', '--die-with-parent', '--unshare-ipc',
    ...['/usr', '/bin', '/lib', '/lib64', '/etc'].filter(existsSync).flatMap(readOnly),
    '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/dev/shm', '--tmpfs', '/tmp',
    '--bind', work, work, '--chdir', work, ...readOnly(host.dir),
    ...(!browser || browser.startsWith('/usr/') ? [] : readOnly(dirname(browser))),
    ...(process.execPath.startsWith('/usr/') ? [] : readOnly(process.execPath)),
    '--ro-bind', resolve('node_modules'), '/runner/node_modules',
    '--ro-bind', resolve('scripts/verify'), '/runner/verify',
    '--ro-bind', join(source.src, bundle), `/runner/${bundle}`,
    ...(existsSync(modules) ? ['--ro-bind', modules, `/runner/${bundle}/node_modules`] : []),
    process.execPath, '/runner/verify/worker.mjs', host.bin, browser, row.name, `/runner/${bundle}/verify.mjs`,
  ]
  await run('bwrap', args, work, env, 180000)
  return JSON.parse(scrub(readFileSync(join(work, 'evidence.json'), 'utf8')))
}

async function execute(row, { source, browser, hosts }) {
  const start = performance.now()
  const { dir: work, remove } = temporary()
  const timings = {}
  const result = { timings, name: row.name, version: row.version, commit: source.commit, install: 'git+file', status: 'unverified', tests: [] }
  let log = '', consoleLog = ''
  try {
    const installation = await install(row, source, work, result, hosts)
    timings.install = Math.round(performance.now() - start)
    const data = await isolated(row, source, browser, work, installation)
    Object.assign(timings, data.result.timings)
    Object.assign(result, data.result, { timings })
    log = data.log
    consoleLog = data.consoleLog
  } catch (error) {
    result.error = scrub(error.message)
    if (error.message.includes('is incompatible with dsh')) {
      result.blocked = 'compatibility'
      result.error = result.error.split('\n').find(line => line.includes('is incompatible with dsh')).split('. Running it')[0]
    }
    if (result.installed) result.fatal = true // isolation worker exited without evidence
  } finally {
    timings.install ??= Math.round(performance.now() - start)
    try {
      if (result.status !== 'passed' || result.cleanupError) {
        mkdirSync(cache, { recursive: true })
        result.artifacts = mkdtempSync(join(cache, 'failure-'))
        writeFileSync(join(result.artifacts, 'host.log'), log)
        writeFileSync(join(result.artifacts, 'browser.log'), consoleLog)
        if (existsSync(join(work, 'failure.png'))) copyFileSync(join(work, 'failure.png'), join(result.artifacts, 'failure.png'))
      }
    } finally {
      const cleanup = performance.now()
      try { remove() } catch (error) { result.cleanupError = `${work}: ${error.message}` }
      timings.cleanup = (timings.cleanup ?? 0) + Math.round(performance.now() - cleanup)
    }
  }
  timings.total = Math.round(performance.now() - start)
  result.cleanup = result.cleanupError ? 'failed' : 'ok'
  if (result.artifacts) writeFileSync(join(result.artifacts, 'result.json'), JSON.stringify(result, null, 2))
  return result
}

function print(row) {
  console.log(`${row.status ?? 'plan'}  ${row.name}  ${row.version}`)
  for (const test of row.tests ?? []) console.log(`  ${test.status}  ${test.name} (${test.ms} ms)`)
  for (const name of row.omitted ?? []) console.log('  omitted (--no-browser)  ' + name)
  if (row.warning) console.log('  Warning:', row.warning)
  if (row.error) console.log(row.error)
  if (row.artifacts) console.log('  Diagnostics:', row.artifacts)
  if (row.timings) console.log('  Timings (ms):', Object.entries(row.timings).map(([key, ms]) => `${key}=${ms}`).join(' '))
  if (row.cleanup) console.log('  Cleanup:', row.cleanupError ?? row.cleanup)
}

async function main() {
  const start = performance.now()
  const options = plan(process.argv.slice(2))
  if (options.help) return console.log(help)
  if (!options.rows.length) throw Error('No active bundles selected')
  if (options.plan) return options.json ? console.log(JSON.stringify(options.rows)) : options.rows.forEach(print)
  const root = temporary()
  const results = new Array(options.rows.length)
  try {
    const source = snapshot(root.dir, options.rows)
    const browser = options.noBrowser ? '' : await prepareBrowser()
    if (!options.json) console.log('Git snapshot:', source.commit)
    const shared = { source, browser, hosts: new Map() }
    let next = 0
    async function lane() {
      while (next < options.rows.length) {
        checkSignal()
        const index = next++
        const result = await execute(options.rows[index], shared)
        results[index] = result
        if (result.status !== 'passed' || result.cleanupError) process.exitCode = 1
        if (result.fatal || result.cleanupError) throw Error('Stopped after isolation or cleanup failure')
      }
    }
    // Drain all lanes before removing their common Git source.
    const count = Math.min(options.jobs, options.rows.length)
    await Promise.all(Array.from({ length: count }, () => lane().catch(cancel)))
    checkSignal()
  } finally {
    root.remove()
    for (const [i, { name, version }] of options.rows.entries()) {
      results[i] ??= { name, version, status: 'unverified', error: 'Stopped before verification' }
    }
    if (options.json) console.log(JSON.stringify(results))
    else {
      results.forEach(print)
      console.log(`Total: ${Math.round(performance.now() - start)} ms`)
    }
  }
}

main().catch(error => { console.error(scrub(error.message)); process.exitCode = 1 })
