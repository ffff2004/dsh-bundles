import { request } from 'node:http'
import { createServer, StartupError } from './server.js'

export const inject = ['webServer', 'subprocess', 'profileContext']
const prefix = '/code-server'
const startPath = `${prefix}/_dsh/start`

// DSH already checks trusted authorities. Compare browser markers with that Host,
// never with client-supplied forwarding headers (TLS may terminate at a proxy).
function allowed(req, peer, upgrade = false) {
  if (peer?.principal?.kind !== 'owner') return false
  const { host, origin } = req.headers
  if (!host || req.headers['sec-fetch-site'] === 'cross-site') return false
  if (!req.url.startsWith(prefix) || new URL(req.url, 'http://local').searchParams.has('token')) return false
  if (origin === undefined) return !upgrade && ['GET', 'HEAD'].includes(req.method)
  return origin === `https://${host}` || origin === `http://${host}`
}

// Allow-list instead of attempting to enumerate all possible credentials.
function upstream(req, socketPath, upgrade = false) {
  const fields = ['host', 'origin', 'user-agent', 'accept', 'accept-language', 'accept-encoding',
    'content-type', 'range', 'if-range', 'if-none-match', 'if-modified-since', 'cache-control']
  if (upgrade) fields.push('sec-websocket-key', 'sec-websocket-version', 'sec-websocket-extensions')
  else fields.push('content-length')
  const headers = Object.fromEntries(fields.filter(k => req.headers[k] !== undefined).map(k => [k, req.headers[k]]))
  if (upgrade) Object.assign(headers, { connection: 'Upgrade', upgrade: 'websocket' })
  return request({ socketPath, agent: false, path: req.url.slice(prefix.length), method: req.method, headers })
}

function httpProxy(req, res, socketPath) {
  const out = upstream(req, socketPath)
  const fail = () => {
    if (res.headersSent) res.destroy()
    else if (!res.destroyed) res.writeHead(502).end()
  }
  res.once('close', () => out.destroy())
  out.on('error', fail)
  out.once('response', reply => {
    reply.on('error', fail)
    if (res.destroyed) return reply.destroy()
    const headers = { ...reply.headers }
    for (const key of ['set-cookie', 'connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'trailer',
      'service-worker-allowed', 'clear-site-data', ...(headers.connection ?? '').toLowerCase().split(',')]) {
      delete headers[key.trim()]
    }
    if (headers.location?.startsWith('/')) headers.location = prefix + headers.location
    res.writeHead(reply.statusCode, headers)
    reply.pipe(res)
  })
  req.pipe(out)
}

function wsProxy(req, socket, head, socketPath) {
  const out = upstream(req, socketPath, true)
  out.setTimeout(15000, () => out.destroy())
  socket.once('close', () => out.destroy())
  out.on('error', () => socket.destroy())
  out.once('response', reply => { reply.destroy(); socket.destroy() })
  out.once('upgrade', (reply, remote, extra) => {
    remote.setTimeout(0)
    if (socket.destroyed || reply.statusCode !== 101) {
      remote.destroy()
      socket.destroy()
      return
    }
    const lines = ['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade']
    for (const key of ['sec-websocket-accept', 'sec-websocket-extensions']) {
      if (reply.headers[key]) lines.push(`${key}: ${reply.headers[key]}`)
    }
    remote.on('error', () => remote.destroy())
    remote.once('close', () => socket.destroy())
    socket.once('close', () => remote.destroy())
    socket.write([...lines, '', ''].join('\r\n'))
    if (extra.length) socket.write(extra)
    if (head.length) remote.write(head)
    remote.pipe(socket).pipe(remote)
  })
  out.end()
}

export function apply(ctx, { executable = 'code-server' } = {}) {
  const active = new Set()
  let wsPath, removeWS, disposed = false
  const server = createServer(ctx, executable, registerUpgrade)

  function track(stream) {
    active.add(stream)
    stream.once('close', () => active.delete(stream))
    stream.on('error', () => stream.destroy())
  }

  // Keep the exact route after an exit so an existing editor can reconnect.
  // If the binary changed, only a freshly loaded editor may use the new route.
  function registerUpgrade(commit) {
    const path = `${prefix}/stable-${commit}`
    if (wsPath === path) return
    const remove = ctx.webServer.registerUpgrade({
      path, auth: 'required',
      async handler(req, socket, head, peer) {
        if (disposed || !allowed(req, peer, true) || req.url.split('?')[0] !== path ||
          req.method !== 'GET' || req.headers.upgrade?.toLowerCase() !== 'websocket') {
          socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
          return
        }
        track(socket)
        try {
          const instance = await server.start()
          if (socket.destroyed || instance.commit !== commit) return socket.destroy()
          wsProxy(req, socket, head, instance.socketPath)
        } catch { socket.destroy() }
      },
    })
    removeWS?.()
    removeWS = remove
    wsPath = path
  }

  async function handler(req, res, peer) {
    res.setHeader('cache-control', 'no-store')
    if (disposed || !allowed(req, peer)) return res.writeHead(403).end()
    const pathname = req.url.split('?')[0]
    if (pathname === prefix) return res.writeHead(308, { location: prefix + '/' + req.url.slice(prefix.length) }).end()
    if (!pathname.startsWith(prefix + '/')) return res.writeHead(400).end()
    if (pathname === startPath && req.method !== 'GET') return res.writeHead(405, { allow: 'GET' }).end()
    track(res)
    req.on('error', () => res.destroy())
    try {
      const { socketPath } = await server.start()
      if (res.destroyed) return
      if (pathname === startPath) return res.writeHead(204).end()
      httpProxy(req, res, socketPath)
    } catch (error) {
      if (res.destroyed) return
      if (pathname !== startPath) return res.writeHead(502).end()
      const message = error instanceof StartupError ? error.message : 'code-server failed to start'
      res.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify({ error: message }))
    }
  }

  ctx.effect(() => {
    const remove = ctx.webServer.register({ kind: 'prefix', path: prefix, auth: 'required', handler })
    return () => {
      disposed = true
      remove()
      removeWS?.()
      for (const stream of active) stream.destroy()
      return server.dispose()
    }
  })
}
