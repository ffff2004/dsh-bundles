// This process and its children live in one private network + PID namespace.
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { writeFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { scenarios } from './scenarios.mjs'
import { startModel } from './model.mjs'

const [bin, executablePath, name, scenario] = process.argv.slice(2)
const home = process.env.HOME, workspace = join(home, 'workspace')
const port = 3080 // fresh network namespace for every combination
const timings = {}
const result = { timings, status: 'unverified', tests: [] }
let browser, child, model, url, log = '', consoleLog = ''
const env = { ...process.env }
const record = chunk => { log = (log + chunk).slice(-65536) }

async function stopHost() {
  if (child && child.exitCode === null && !child.signalCode) {
    const exited = once(child, 'exit')
    child.kill('SIGTERM')
    await exited
  }
  await model?.close()
  model = undefined
}

async function restart(patch) {
  await stopHost()
  url = undefined
  log = ''
  await boot(patch)
}

async function boot(patch) {
  if (Object.keys(networkInterfaces()).join() !== 'lo') {
    result.fatal = true
    throw Error('Expected loopback only')
  }
  execFileSync('git', ['init', '-q', workspace])
  model = await startModel({ home, dshHome: env.DSH_HOME, workspace, env, port, getUrl: () => url })
  if (patch) {
    const file = join(env.DSH_HOME, 'profiles/web/cordis.patch.yml')
    writeFileSync(file, patch({ baseUrl: env.DEEPSEEK_BASE_URL }))
  }
  const config = execFileSync(bin, ['web', '--dump-config'], { env, encoding: 'utf8', timeout: 20000 })
  if (!config.split('\n').includes('# == ' + name)) throw Error('Missing bundle in effective web configuration: ' + name)
  child = spawn(bin, ['web', '--host', '127.0.0.1', '--port', String(port), '--no-open'], { cwd: workspace, env })
  child.stdout.on('data', record)
  child.stderr.on('data', record)
  await waitForHost()
}

async function waitForHost() {
  for (let i = 0; i < 300 && child.exitCode === null; i++) {
    url = log.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\S*)/u)?.[1]
    if (url) break
    await delay(100)
  }
  // alpha.1 can start without the optional hot reload timer. Never ignore other load errors.
  if (log.includes('did not activate')) {
    const warning = 'hmr (@deepseek-ai/dsh-hmr): pending (waiting for service: timer)'
    if (!log.includes('1 entry did not activate\n' + warning) || log.match(/did not activate/gu).length !== 1) {
      throw Error('Web host did not activate cleanly; see host.log')
    }
    result.warning = warning
  }
  if (!url) throw Error('Web host failed to start; see host.log')
  result.assembled = true
}

async function getBrowser() {
  if (browser) return browser
  const { chromium } = await import('playwright')
  browser = await chromium.launch({ executablePath, headless: true })
  browser.on('context', context => {
    context.setDefaultTimeout(12000)
    context.on('console', message => { consoleLog = (consoleLog + message.text() + '\n').slice(-16384) })
    context.on('weberror', error => { consoleLog += error.error().stack + '\n' })
  })
  return browser
}

async function measure(stage, operation) {
  const start = performance.now()
  try { return await operation() } finally { timings[stage] = Math.round(performance.now() - start) }
}

try {
  await measure('boot', boot)
  const report = await measure('scenarios', async () => {
    const { default: verify } = await import(scenario)
    return scenarios(verify, {
      workspace, port, url, restart, conversation: options => model.conversation(options),
      webConversation: options => model.webConversation(browser, options),
    }, executablePath ? getBrowser : undefined)
  })
  Object.assign(result, report)
  if (report.status === 'passed' && (child.exitCode !== null || child.signalCode)) {
    result.status = 'unverified'
    result.error = 'Web host exited unexpectedly'
  }
} catch (error) {
  result.error = error.stack || String(error)
} finally {
  const start = performance.now()
  const page = result.error && browser?.contexts().flatMap(c => c.pages()).at(-1)
  if (page) await page.screenshot({ path: 'failure.png', timeout: 3000 }).catch(() => {})
  try {
    await browser?.close()
    await stopHost()
  } catch (error) { result.cleanupError = error.message }
  result.browserStarted = Boolean(browser)
  timings.cleanup = Math.round(performance.now() - start)
  writeFileSync('evidence.json', JSON.stringify({ result, log, consoleLog }))
}
