import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chmod, mkdtemp, rm, stat } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { apply } from './index.js'

const start = '/code-server/_dsh/start'
const commit = 'a'.repeat(40)
const ws = `/code-server/stable-${commit}`
const credentials = { cookie: 'dsh=secret', authorization: 'Bearer secret', 'x-dsh-key': 'secret',
  referer: 'https://localhost/?token=secret' }

function handle(done, terminate = () => {}) {
  return { done, terminate, waitForExit: async () => { await done.catch(() => {}); return true } }
}

// Use real HTTP streams on both sides, replacing only the host and the CLI.
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ide-test-'))
  const upgrades = new Map()
  let route, dispose
  const state = { dir, upgrades, launches: [], probes: 0, seen: [], commit }
  const webServer = {
    register(row) {
      route = row
      return () => { route = undefined }
    },
    registerUpgrade(row) {
      assert(!upgrades.has(row.path))
      upgrades.set(row.path, row)
      return () => upgrades.delete(row.path)
    },
  }

  function spawn({ argv, signal }) {
    if (argv.includes('--version')) {
      state.probes++
      if (state.probe) return state.probe(signal)
      const output = JSON.stringify({ commit: state.commit })
      return { ...handle(Promise.resolve({ exitCode: 0 })), collected: { stdout: { readFrom: () => ({ text: output }) } } }
    }
    const arg = flag => argv[argv.indexOf(flag) + 1]
    state.launches.push({ executable: argv[0], arg, argv })
    const done = Promise.withResolvers()
    const back = createServer(async (req, res) => {
      if (req.url === '/healthz') return res.end()
      let body = ''
      for await (const chunk of req) body += chunk
      state.seen.push({ url: req.url, headers: req.headers, body })
      res.writeHead(200, { 'set-cookie': 'private=1', 'x-test': 'yes' }).end('editor')
    })
    back.on('upgrade', (req, socket) => {
      state.seen.push({ url: req.url, headers: req.headers })
      socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSet-Cookie: x=y\r\n\r\nhello')
      socket.pipe(socket)
    })
    const path = arg('--socket')
    back.listen(path, () => chmod(path, 0o600))
    state.crash = () => done.resolve({ exitCode: 1 })
    function terminate() {
      if (back.listening) back.close()
      done.resolve({ exitCode: 0 })
    }
    signal.addEventListener('abort', terminate, { once: true })
    return handle(done.promise, terminate)
  }

  const resolveExecutable = async command => {
    if (state.missing) {
      throw Object.assign(Error('secret'), { code: 'SUBPROCESS_EXECUTABLE_NOT_FOUND' })
    }
    return command
  }
  apply({ webServer, profileContext: { dir }, subprocess: { spawn, resolveExecutable }, logger: console,
    effect: fn => { dispose = fn() } }, { executable: '/opt/bin/code-server' })
  assert.equal(route.auth, 'required')
  const peer = req => ({ principal: { kind: req.headers['x-role'] ?? 'owner' } })
  const front = createServer((req, res) => route.handler(req, res, peer(req)))
  front.on('upgrade', (req, socket, head) => upgrades.get(req.url.split('?')[0]).handler(req, socket, head, peer(req)))
  front.listen(0, '127.0.0.1')
  await once(front, 'listening')
  const origin = `http://127.0.0.1:${front.address().port}`
  state.origin = origin
  state.get = (path = start, options) => fetch(origin + path, options)
  state.upgrade = (headers, path = ws) => new Promise((resolve, reject) => {
    const req = request(origin + path, { headers: { connection: 'Upgrade', upgrade: 'websocket', ...headers } })
    req.on('error', reject)
    req.on('response', res => { res.resume(); resolve({ res }) })
    req.on('upgrade', (res, socket, head) => resolve({ res, socket, head }))
    req.end()
  })
  state.dispose = async () => { if (route) await dispose() }
  t.after(async () => {
    await state.dispose()
    front.close()
    await rm(dir, { recursive: true, force: true })
  })
  return state
}

test('owner and source checks run before startup; start is GET-only', async t => {
  const f = await fixture(t)
  for (const headers of [{ 'x-role': 'guest' }, { origin: 'null' }, { origin: 'https://other' }, { 'sec-fetch-site': 'cross-site' }]) {
    assert.equal((await f.get(start, { headers })).status, 403)
  }
  assert.equal((await f.get(start + '?token=secret')).status, 403)
  assert.equal((await f.get(start, { method: 'POST', headers: { origin: f.origin } })).status, 405)
  assert.equal(f.probes, 0)
})

test('concurrent starts share a private server; profile data outlives disposable sockets', async t => {
  const f = await fixture(t)
  const responses = await Promise.all([f.get(), f.get(), f.get()])
  for (const res of responses) {
    assert.equal(res.status, 204)
    assert.equal(res.headers.get('cache-control'), 'no-store')
  }
  assert.equal(f.probes, 1)
  assert.equal(f.launches.length, 1)
  const [{ executable, arg, argv }] = f.launches
  assert.equal(executable, '/opt/bin/code-server')
  assert.equal(arg('--socket-mode'), '0600')
  assert.equal(arg('--auth'), 'none')
  assert(argv.includes('--disable-proxy'))
  const root = dirname(arg('--socket'))
  assert.equal((await stat(root)).mode & 0o777, 0o700)
  assert.equal(dirname(arg('--session-socket')), root)
  assert.equal(arg('--user-data-dir'), join(f.dir, 'code-server/data'))
  assert.equal(arg('--extensions-dir'), join(f.dir, 'code-server/extensions'))
  await f.dispose()
  await assert.rejects(stat(root), { code: 'ENOENT' })
  assert((await stat(join(f.dir, 'code-server'))).isDirectory())
  assert.equal(f.upgrades.size, 0)
})

test('startup diagnostics are safe, uncached and retryable', async t => {
  const f = await fixture(t)
  f.missing = true
  const res = await f.get()
  assert.equal(res.status, 503)
  assert.equal(res.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await res.json(), { error: 'code-server executable not found' })
  f.commit = 'invalid'
  f.missing = false
  const failure = await f.get()
  assert.equal(failure.status, 503)
  assert.deepEqual(await failure.json(), { error: 'Unrecognized code-server build. Use an official release.' })
  f.commit = commit
  assert.equal((await f.get()).status, 204)
})

test('HTTP and exact upgrades strip the mount and credentials; unload closes tunnels', async t => {
  const f = await fixture(t)
  const headers = { origin: f.origin, ...credentials }
  const res = await f.get('/code-server/file?q=1', { headers, method: 'POST', body: 'data' })
  assert.equal(await res.text(), 'editor')
  assert.equal(res.headers.get('x-test'), 'yes')
  assert(!res.headers.has('set-cookie'))
  assert.equal(f.seen[0].url, '/file?q=1')
  assert.equal(f.seen[0].body, 'data')
  assert.equal(f.upgrades.get(ws).auth, 'required')
  for (const bad of [{}, { origin: 'https://evil' }, { ...headers, 'x-role': 'guest' }]) {
    assert.equal((await f.upgrade(bad)).res.statusCode, 403)
  }
  const tunnel = await f.upgrade(headers, ws + '?reconnectionToken=abc')
  assert.equal(tunnel.res.headers['set-cookie'], undefined)
  assert.equal(tunnel.head.toString(), 'hello')
  assert.equal(f.seen[1].url, `/stable-${commit}?reconnectionToken=abc`)
  for (const req of f.seen) for (const key of Object.keys(credentials)) assert.equal(req.headers[key], undefined)
  const closed = once(tunnel.socket, 'close')
  tunnel.socket.resume()
  await f.dispose()
  await closed
})

test('an existing editor can wake a crashed server; changing commit replaces the exact route', async t => {
  const f = await fixture(t)
  await f.get()
  f.crash()
  const tunnel = await f.upgrade({ origin: f.origin })
  assert.equal(tunnel.res.statusCode, 101)
  assert.equal(f.launches.length, 2)
  tunnel.socket.destroy()
  f.crash()
  f.commit = 'b'.repeat(40)
  assert.equal((await f.get()).status, 204)
  assert.deepEqual([...f.upgrades.keys()], [`/code-server/stable-${f.commit}`])
})

test('unload during a pending version check cancels startup and cannot register a late route', async t => {
  const f = await fixture(t)
  const started = Promise.withResolvers()
  f.probe = signal => {
    started.resolve()
    return handle(once(signal, 'abort').then(() => ({ exitCode: 1 })))
  }
  const res = f.get().catch(() => null)
  await started.promise
  await f.dispose()
  await res
  assert.equal(f.launches.length, 0)
  assert.equal(f.upgrades.size, 0)
})
