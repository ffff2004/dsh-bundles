import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** One stdio connection. Never replay an interrupted tool call, even after a restart. */
class Connection {
  pending = new Map()
  threads = new WeakMap()
  sequence = 0
  busy = 0
  closed = false

  constructor({ codex, codexHome, idleMs }) {
    this.idleMs = idleMs
    this.child = spawn(codex, ['app-server', '-c', 'mcp_servers={}', '-c', 'features.hooks=false'], {
      cwd: tmpdir(), env: { ...process.env, CODEX_HOME: codexHome }, stdio: ['pipe', 'pipe', 'ignore'],
    })
    const terminate = () => this.close(new Error('Codex app-server disconnected. Check the CLI and login before retrying.'))
    this.child.once('error', terminate)
    this.child.once('exit', terminate)
    this.child.stdin.on('error', terminate)
    const lines = createInterface({ input: this.child.stdout, crlfDelay: Infinity })
    lines.on('error', terminate)
    lines.on('line', line => {
      let data
      try { data = JSON.parse(line) } catch { return terminate() }
      if (data?.id == null) return
      if (data.method) {
        // Never answer a server-initiated approval, login or input request affirmatively.
        this.send({ id: data.id, error: { code: -32601, message: 'Interactive requests require Codex.' } })
        return
      }
      const waiter = this.pending.get(data.id)
      if (data.error) waiter?.reject(new Error(`Codex ${waiter.method} failed (${data.error.code}). Check connection and app authorization in Codex.`))
      else waiter?.resolve(data.result)
    })
    this.ready = this.rpc('initialize', {
      clientInfo: { name: 'dsh_codex_apps', version: '0.1' },
      capabilities: { experimentalApi: true },
    }).then(() => this.send({ method: 'initialized', params: {} }))
  }

  send(value) {
    if (!this.closed) this.child.stdin.write(JSON.stringify(value) + '\n')
  }

  async rpc(method, params, signal) {
    signal?.throwIfAborted()
    if (this.closed) throw new Error('Codex Apps connection closed')
    clearTimeout(this.idle)
    const id = ++this.sequence
    const task = Promise.withResolvers()
    this.pending.set(id, { ...task, method })
    const abort = () => {
      this.send({ method: '$/cancelRequest', params: { id } })
      task.reject(signal.reason)
    }
    signal?.addEventListener('abort', abort, { once: true })
    const timeout = setTimeout(() => {
      this.send({ method: '$/cancelRequest', params: { id } })
      task.reject(new Error(`Codex ${method} timed out. Outcome unknown, do not resubmit automatically.`))
    }, method === 'mcpServer/tool/call' ? 300000 : 60000)
    try {
      this.send({ id, method, params })
      return await task.promise
    } finally {
      signal?.removeEventListener('abort', abort)
      clearTimeout(timeout)
      this.pending.delete(id)
      this.scheduleIdle()
    }
  }

  scheduleIdle() {
    if (this.closed || this.pending.size || this.busy) return
    clearTimeout(this.idle)
    this.idle = setTimeout(() => this.close(), this.idleMs).unref()
  }

  async session(agent) {
    await this.ready
    if (!this.threads.has(agent)) {
      const start = this.rpc('thread/start', {
        ephemeral: true, cwd: tmpdir(), sandbox: 'read-only', approvalPolicy: 'never',
      }).then(({ thread }) => ({ threadId: thread.id, uploads: new Map() }))
      this.threads.set(agent, start)
      start.catch(() => this.threads.delete(agent))
    }
    return this.threads.get(agent)
  }

  async release(agent) {
    const start = this.threads.get(agent)
    this.threads.delete(agent)
    if (!start) return
    const { threadId } = await start
    if (!this.closed) await this.rpc('thread/unsubscribe', { threadId })
  }

  close(error = new Error('Codex Apps closed')) {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.idle)
    for (const waiter of this.pending.values()) waiter.reject(error)
    this.child.stdin.end()
    this.child.kill()
  }
}

async function credentialRevision(codexHome) {
  const info = await stat(join(codexHome, 'auth.json'))
  return [info.ino, info.size, info.mtimeMs].join(':')
}

export class Bridge {
  constructor(config) { this.config = config }

  async use(agent, signal, action) {
    const key = await credentialRevision(this.config.codexHome)
    signal?.throwIfAborted()
    if (this.key !== key || this.connection?.closed) {
      this.close()
      this.connection = new Connection(this.config)
      this.key = key
    }
    const conn = this.connection
    conn.busy++
    clearTimeout(conn.idle)
    try {
      const session = await conn.session(agent)
      const checkAccount = async () => {
        if (conn.closed || key !== await credentialRevision(this.config.codexHome)) {
          conn.close()
          throw new Error('Codex account or credential changed. Recheck the active account.')
        }
      }
      const request = async (method, params) => {
        await checkAccount()
        return conn.rpc(method, { threadId: session.threadId, ...params }, signal)
      }
      const list = async connectorId => {
        const result = await request('mcpServerStatus/list', { serverName: 'codex_apps', connectorId })
        const tools = result.data.find(server => server.name === 'codex_apps')?.tools ?? {}
        return Object.entries(tools).filter(([, tool]) =>
          (tool._meta?.connector_id ?? tool._meta?.connectorId) === connectorId)
      }
      const call = (tool, args) => request('mcpServer/tool/call', { server: 'codex_apps', tool, arguments: args })
      return await action({ ...session, list, call, checkAccount })
    } finally {
      conn.busy--
      conn.scheduleIdle()
    }
  }

  release(agent) { return this.connection?.release(agent) }
  close() { this.connection?.close() }
}
