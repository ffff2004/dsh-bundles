import { execFileSync, spawn } from 'node:child_process'
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright'

export const cache = resolve(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'dsh-bundles/verify')
const pnpm = process.env.npm_execpath || '/usr/bin/pnpm'
export function environment(home) {
  return { HOME: home, DSH_HOME: join(home, '.dsh'), LANG: 'C.UTF-8',
    PATH: [dirname(process.execPath), dirname(pnpm), '/usr/bin', '/bin'].join(':'),
    XDG_CONFIG_HOME: join(home, '.config'), XDG_CACHE_HOME: join(home, '.cache'),
    XDG_DATA_HOME: join(home, '.local/share'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' }
}

export function temporary() {
  const base = realpathSync(tmpdir())
  const dir = mkdtempSync(join(base, 'verify-dsh-'))
  const { dev, ino } = lstatSync(dir)
  return { dir, remove() {
    const current = lstatSync(dir)
    if (dirname(dir) !== base || current.dev !== dev || current.ino !== ino || !current.isDirectory()) throw Error('Temporary directory changed: ' + dir)
    rmSync(dir, { recursive: true, maxRetries: 3 })
  } }
}

export function snapshot(root, rows) {
  const src = join(root, 'source')
  mkdirSync(src)
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: environment(root), encoding: 'utf8' })
  const dirs = [...new Set(rows.map(row => relative('.', row.dir)))]
  const files = git('.', 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...dirs)
  for (const file of new Set(files.split('\0').filter(Boolean))) {
    if (!existsSync(file)) continue // unstaged deletion
    if (!lstatSync(file).isFile() || realpathSync(file) !== resolve(file)) throw Error('Not a regular snapshot file: ' + file)
    const target = join(src, file)
    mkdirSync(dirname(target), { recursive: true })
    copyFileSync(file, target)
  }
  git(src, 'init', '-q')
  git(src, 'add', '-f', '.')
  git(src, '-c', 'user.name=Verify', '-c', 'user.email=verify@example.invalid', 'commit', '-qm', 'snapshot')
  return { src, commit: git(src, 'rev-parse', 'HEAD').trim() }
}

// All commands run serially. Terminate the whole command group on cancellation.
let active, interrupted
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => {
  interrupted = Error('Interrupted: ' + signal)
  active?.(interrupted)
})
export function checkSignal() { if (interrupted) throw interrupted }
export function run(file, args, cwd, env, timeout = 120000) {
  checkSignal()
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = '', failure
    child.stdout.on('data', data => { out = (out + data).slice(-131072) })
    child.stderr.on('data', data => { err = (err + data).slice(-32768) })
    child.on('error', error => { failure = error })
    function stop(error) {
      failure = error
      if (child.pid) { try { process.kill(-child.pid, 'SIGKILL') } catch (e) { if (e.code !== 'ESRCH') failure = e } }
    }
    active = stop
    const timer = setTimeout(() => stop(Error('Timed out: ' + file)), timeout)
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      active = undefined
      if (failure || code !== 0) reject(Error([failure?.message ?? `${file} exited ${signal || code}`, err, out].join('\n').trim()))
      else resolve(out.trim())
    })
  })
}

export async function prepareBrowser() {
  if (existsSync('/usr/bin/chromium')) return '/usr/bin/chromium'
  const home = join(cache, 'install')
  mkdirSync(home, { recursive: true })
  const executable = chromium.executablePath()
  if (!existsSync(executable)) {
    const env = { ...environment(home), PLAYWRIGHT_BROWSERS_PATH: dirname(dirname(dirname(executable))) }
    const cli = fileURLToPath(new URL('cli.js', import.meta.resolve('playwright/package.json')))
    await run(process.execPath, [cli, 'install', 'chromium', '--no-shell'], home, env, 600000)
  }
  return executable
}

export async function prepareHost(version) {
  const dir = join(cache, 'hosts', version)
  const bin = join(dir, 'node_modules/.bin/dsh')
  if (!existsSync(bin)) {
    const home = join(cache, 'install')
    mkdirSync(home, { recursive: true })
    mkdirSync(dirname(dir), { recursive: true })
    const build = mkdtempSync(join(dirname(dir), '.build-'))
    try {
      writeFileSync(join(build, 'package.json'), JSON.stringify({ private: true }))
      await run(pnpm, ['add', '--ignore-scripts', '-E', '@deepseek-ai/dsh@' + version], build, environment(home), 600000)
      // Another invocation may have populated the same cache while we installed.
      if (!existsSync(bin)) renameSync(build, dir)
    } finally {
      if (existsSync(build) && dirname(build) === dirname(dir)) rmSync(build, { recursive: true, force: true })
    }
  }
  return { dir, bin }
}

export async function install({ dir, name, version }, { src, commit }, work, result) {
  const host = await prepareHost(version)
  const env = environment(work)
  const actual = await run(host.bin, ['--version'], work, env)
  if (actual !== version) throw Error(`Expected DSH ${version}, got ${actual}`)
  result.actual = actual
  const spec = `git+${pathToFileURL(src)}#${commit}&path:/${relative('.', dir)}`
  await run(host.bin, ['plugin', '--profile', 'web', 'add', '--ignore-scripts', spec], work, env)
  const profile = join(env.DSH_HOME, 'profiles/web')
  const pkg = JSON.parse(readFileSync(join(profile, 'package.json')))
  if (pkg.dependencies?.[name] !== spec || !pkg.dsh?.profile?.bundles?.includes(name)) throw Error('Unconfirmed Git installation: ' + name)
  result.installed = true
  return { host, env }
}
