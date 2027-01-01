import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { get } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

// Only these fixed diagnostics may cross the HTTP boundary.
export class StartupError extends Error {}

async function terminate(handle) {
  if (!handle) return
  handle.terminate()
  // done only covers the immediate executable; the wrapper may leave descendants.
  const gone = await handle.waitForExit(AbortSignal.timeout(5000))
  if (!gone) throw Error('code-server process tree still running')
}

async function version(spawn, signal) {
  const probe = spawn(['--version', '--json'], AbortSignal.any([signal, AbortSignal.timeout(10000)]))
  try {
    const unsupported = new StartupError('Unrecognized code-server build. Use an official release.')
    if ((await probe.done).exitCode !== 0) throw unsupported
    const line = probe.collected.stdout.readFrom(0).text.trim().split('\n').at(-1)
    let commit
    try { commit = JSON.parse(line)?.commit } catch { throw unsupported }
    if (!/^[a-f0-9]{40}$/i.test(commit)) throw unsupported
    return commit
  } finally {
    await terminate(probe)
  }
}

// Socket creation precedes route registration. Wait for an actual HTTP response.
async function listening(socketPath, signal) {
  const info = await stat(socketPath).catch(error => { if (error.code !== 'ENOENT') throw error })
  if (!info?.isSocket() || (info.mode & 0o777) !== 0o600) return false
  return new Promise(resolve => {
    get({ socketPath, path: '/healthz', agent: false, signal }, res => {
      res.resume()
      resolve(res.statusCode === 200)
    }).on('error', () => resolve(false))
  })
}

export function createServer(ctx, executable, registerUpgrade) {
  const stop = new AbortController()
  const { signal } = stop
  const profile = join(ctx.profileContext.dir, 'code-server')
  let current
  let drained = Promise.resolve()

  async function run(previous, ready) {
    let root, child
    try {
      await previous
      signal.throwIfAborted()
      const binary = await ctx.subprocess.resolveExecutable(executable, undefined, signal)
      await mkdir(profile, { recursive: true, mode: 0o700 })
      root = await mkdtemp(join(tmpdir(), 'dsh-cs-'))
      const socketPath = join(root, 'server.sock')
      const session = join(root, 'session.sock')
      if (Buffer.byteLength(session) >= 104) throw Error('TMPDIR too long for unix sockets')
      const config = join(root, 'config.yaml')
      await writeFile(config, '{}\n', { mode: 0o600 })

      function spawn(args, signal) {
        signal.throwIfAborted()
        return ctx.subprocess.spawn({
          argv: [binary, '--config', config, '--user-data-dir', join(profile, 'data'),
            '--extensions-dir', join(profile, 'extensions'), '--session-socket', session, ...args],
          cwd: root, graceMs: 1500, signal,
          env: { TMPDIR: root, VSCODE_IPC_HOOK_CLI: undefined, CODE_SERVER_PARENT_PID: undefined,
            VSCODE_OPTIONS: undefined, VSCODE_PROXY_URI: undefined },
          stdio: { stdin: 'ignore', stdout: { maxBytes: 8192 }, stderr: { maxBytes: 8192 } },
        })
      }

      const commit = await version(spawn, signal)
      child = spawn([
        '--socket', socketPath, '--socket-mode', '0600', '--auth', 'none', '--disable-proxy',
        '--disable-update-check', '--disable-telemetry',
      ], signal)
      const exited = new AbortController()
      const done = child.done.finally(() => exited.abort())
      const startup = AbortSignal.any([signal, exited.signal, AbortSignal.timeout(15000)])
      const wait = async () => {
        while (!await listening(socketPath, startup)) await sleep(50, undefined, { signal: startup })
      }
      await Promise.race([done, wait()])
      startup.throwIfAborted()
      registerUpgrade(commit)
      ready.resolve({ socketPath, commit })
      await done
    } catch (error) {
      const missing = ['SUBPROCESS_EXECUTABLE_NOT_FOUND', 'SUBPROCESS_SPAWN_NOT_FOUND'].includes(error?.code)
      if (missing) ready.reject(new StartupError('code-server executable not found'))
      else ready.reject(error)
    } finally {
      current = undefined
      await terminate(child)
      if (root) await rm(root, { recursive: true, force: true, maxRetries: 3 })
    }
  }

  return {
    // No restart timer. The next admitted request waits for the old generation to drain.
    start() {
      signal.throwIfAborted()
      if (!current) {
        const ready = Promise.withResolvers()
        current = ready.promise
        drained = run(drained, ready).catch(error => {
          // Never launch a replacement over a process tree of unknown status.
          stop.abort(error)
          ctx.logger.warn('code-server cleanup failed; reload required')
        })
      }
      return current
    },
    dispose() {
      stop.abort()
      return drained
    },
  }
}
