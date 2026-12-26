import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { apply } from './exec.js'

function harness(t, { deny = false } = {}) {
  const tools = new Map()
  const children = []
  const dispose = []
  const effect = fn => dispose.push(fn())
  const agents = new Map()
  function owner() {
    const agent = { id: agents.size, ctx: { effect }, session: { readEvents: () => [] } }
    agents.set(agent.id, agent)
    return agent
  }
  const agent = owner()
  function spawn({ signal }, tty = false) {
    const { resolve, promise } = Promise.withResolvers()
    const output = new PassThrough()
    const stderr = new PassThrough()
    const child = {
      done: promise,
      exit(exitCode) {
        output.end()
        stderr.end()
        resolve({ exitCode })
      },
      terminate() { this.exit(null) },
      async waitForExit() { return true },
      ...(tty ? { output, write: text => output.write(text) } : { stdout: output, stderr }),
    }
    signal.addEventListener('abort', () => child.terminate(), { once: true })
    children.push(child)
    return child
  }
  apply({
    tools: { register: tool => tools.set(tool.name, tool) },
    agents,
    effect,
    on() {},
    sandboxPolicy: { resolve: () => ({ mode: 'read-only' }) },
    sandbox: { confine(argv) { if (deny) throw new Error('denied'); return { argv } } },
    workingDirectory: { ensure: () => '/tmp' },
    shellEnv: { collect: () => ({}) },
    subprocess: { spawn, spawnTerminal: spec => spawn(spec, true) },
  })
  t.after(async () => { for (const fn of dispose.toReversed()) await fn() })
  return {
    owner, children,
    start: args => tools.get('exec_command').execute({ cmd: 'cmd', yield_time_ms: 0, ...args }, { agent, signal: AbortSignal.timeout(5000) }),
    poll: (id, chars = '', caller = agent) => tools.get('write_stdin').execute({ session_id: id, chars, yield_time_ms: 5 }, { agent: caller, signal: AbortSignal.timeout(5000) }),
  }
}

test('exec_command and write_stdin expose incremental output and retire finished sessions', async t => {
  const { children, start, poll, owner } = harness(t)
  const { session_id: id } = await start()
  assert.ok(Number.isSafeInteger(id))
  await assert.rejects(poll(id, '', owner()), /session_id/)
  await assert.rejects(poll(id, 'unexpected'), /tty/)
  children[0].stdout.write('first')
  assert.equal((await poll(id)).output, 'first')
  children[0].stderr.write('second')
  children[0].exit(13)
  const result = await poll(id)
  assert.equal(result.output, 'second')
  assert.equal(result.exit_code, 13)
  assert.equal(result.session_id, undefined)
  await assert.rejects(poll(id), /session_id/)
})

test('PTY accepts exact input, including newlines, and returns signal-independent exit status', async t => {
  const { start, poll, children } = harness(t)
  const { session_id: id } = await start({ tty: true })
  assert.equal((await poll(id, 'a\nb')).output, 'a\nb')
  children[0].exit(0)
  assert.equal((await poll(id)).exit_code, 0)
})

test('both transports fail closed when confinement fails', async t => {
  const { start } = harness(t, { deny: true })
  for (const tty of [true, false]) await assert.rejects(start({ tty }), /denied/)
})
