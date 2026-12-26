import { randomInt } from 'node:crypto'
import { resolve } from 'node:path'
import { finished } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import { assertOwner } from './owner.js'

export const inject = ['tools', 'agents', 'subprocess', 'sandboxPolicy', 'sandbox', 'workingDirectory', 'shellEnv']

const MAX_PENDING = 32
const BUFFER_CHARS = 256 * 1024
const waitParameters = {
  yield_time_ms: { type: 'integer', description: 'Wait up to 30000 ms before yielding a session_id, default 10000.' },
  max_output_tokens: { type: 'integer', description: 'Output budget, estimated at four characters per token.' },
}
const output = {
  schema: {
    type: 'object', additionalProperties: false,
    properties: {
      output: { type: 'string', required: true },
      wall_time_seconds: { type: 'number', required: true },
      session_id: { type: 'integer' },
      exit_code: { oneOf: [{ type: 'integer' }, { type: 'null' }] },
      signal: { type: 'string' },
    },
  },
  render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }],
}

function checkArgs(args) {
  if (args.yield_time_ms < 0 || args.max_output_tokens < 1) {
    throw new ToolArgsError(['yield_time_ms must be nonnegative and max_output_tokens must be positive'])
  }
}

// Drain both kinds of process continuously, retaining only a bounded tail between polls.
function collect(run, stream) {
  stream.setEncoding('utf8')
  stream.on('data', text => {
    run.text += text
    if (run.text.length > BUFFER_CHARS) {
      run.dropped = true
      run.text = run.text.slice(-BUFFER_CHARS)
    }
  })
  return finished(stream, { cleanup: true })
}

function drain(run, tokens = 10000) {
  const size = Math.min(BUFFER_CHARS, tokens * 4)
  const text = run.text
  const prefix = run.dropped ? '[Earlier output dropped]\n' : ''
  run.text = ''
  run.dropped = false
  return prefix + (text.length <= size ? text :
    text.slice(0, size / 2) + '\n[Output truncated]\n' + text.slice(-size / 2)).toWellFormed()
}

async function launch(ctx, exec, args, run) {
  const cwd = resolve(await ctx.workingDirectory.ensure(exec.agent, run.controller.signal), args.workdir ?? '.')
  // Long-lived commands must not retain a transient parent escalation.
  const policy = ctx.sandboxPolicy.resolve({ session: exec.agent.session })
  run.mode = policy.mode
  const shell = args.shell ?? 'bash'
  const command = [shell, args.login === false ? '-c' : '-lc', args.cmd]
  const signal = run.controller.signal
  const argv = policy.mode === 'danger-full-access'
    ? command
    : (await ctx.sandbox.confine(command, policy, signal)).argv
  signal.throwIfAborted()
  const spec = { argv, cwd, signal, env: ctx.shellEnv.collect(exec), graceMs: 500 }
  const child = args.tty
    ? await ctx.subprocess.spawnTerminal({ ...spec, terminalType: 'xterm-256color', rows: 24, cols: 100 })
    : ctx.subprocess.spawn({ ...spec, stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' } })
  run.child = child
  run.ready.resolve()
  const streams = args.tty ? [child.output] : [child.stdout, child.stderr]
  const [result] = await Promise.all([child.done, ...streams.map(stream => collect(run, stream))])
  return result
}

async function stop(run) {
  run.controller.abort()
  await run.done
  if (run.child) {
    await run.child.terminate()
    if (!run.tty) await run.child.waitForExit()
  }
}

async function poll(runs, run, args, signal) {
  const start = performance.now()
  const timer = new AbortController()
  run.busy = true
  const cancel = () => run.controller.abort()
  signal.addEventListener('abort', cancel, { once: true })
  try {
    signal.throwIfAborted()
    if (args.chars) {
      if (!run.tty) throw new ToolArgsError(['stdin is unavailable. Start an interactive command with tty: true.'])
      await run.ready.promise
      signal.throwIfAborted()
      if (!run.failure && !run.result) await run.child.write(args.chars)
    }
    const wait = Math.min(args.yield_time_ms ?? 10000, 30000)
    await Promise.race([run.done, delay(wait, undefined, { signal: AbortSignal.any([signal, timer.signal]) })])
    signal.throwIfAborted()
    if (run.failure) throw run.failure
    const value = { output: drain(run, args.max_output_tokens ?? run.outputTokens), wall_time_seconds: (performance.now() - start) / 1000 }
    if (!run.result) return { ...value, session_id: run.id }
    return { ...value, exit_code: run.result.exitCode, ...(run.result.signal && { signal: run.result.signal }) }
  } finally {
    timer.abort()
    signal.removeEventListener('abort', cancel)
    run.busy = false
    if (run.result || run.failure || signal.aborted) {
      runs.delete(run.id)
      await stop(run)
    }
  }
}

export function apply(ctx) {
  const owners = new Map()
  let next = randomInt(10000, 1000000)
  async function release(agent) {
    const runs = owners.get(agent)
    owners.delete(agent)
    if (runs) await Promise.all([...runs.values()].map(stop))
  }
  ctx.effect(() => () => Promise.all([...owners.keys()].map(release)), 'codex-exec.cleanup')
  // Match the persistent-terminal backend: don't leave an interactive shell
  // running with stale grants when the user changes sandbox mode.
  ctx.on('internal/dispatch', (_, name, args) => {
    if (name !== 'session/event') return
    const [session, event] = args
    if (event.type !== 'sandbox/mode') return
    for (const [agent, runs] of owners) {
      if (agent.session !== session) continue
      for (const run of runs.values()) {
        if (!run.result && !run.failure && run.mode !== event.data.mode) run.controller.abort()
      }
    }
  }, { global: true })

  async function authorize(exec) {
    const agent = exec.agent
    if (!agent || ctx.agents.get(agent.id) !== agent || exec.host) throw new Error('A local, active Agent is required')
    await assertOwner(agent.session, ctx.agents)
    return agent
  }
  ctx.tools.register(defineTool({
    name: 'exec_command',
    description: 'Run a fresh local shell under the current DSH sandbox. Use write_stdin to poll session_id. No automatic permission escalation. Check exit_code.',
    parameters: {
      cmd: { type: 'string', required: true },
      workdir: { type: 'string' },
      tty: { type: 'boolean', description: 'Enable a PTY and interactive stdin.' },
      shell: { type: 'string', description: 'Shell executable, defaults to bash.' },
      login: { type: 'boolean', description: 'Start a login shell, default true.' },
      ...waitParameters,
    },
    output,
    isConcurrencySafe: () => true,
    presentCall: args => ({ card: 'terminal', title: args.cmd, cwd: args.workdir }),
    async execute(args, exec) {
      const agent = await authorize(exec)
      checkArgs(args)
      if (!args.cmd.trim() || args.shell?.startsWith('-') || args.sandbox_permissions && args.sandbox_permissions !== 'use_default') {
        throw new ToolArgsError(['Provide a command and use the current DSH sandbox.'])
      }
      let runs = owners.get(agent)
      if (!runs) {
        agent.ctx.effect(() => () => release(agent), 'codex-exec.agent')
        owners.set(agent, runs = new Map())
      }
      if (runs.size >= MAX_PENDING) throw new Error('Poll outstanding sessions before starting more commands')
      exec.signal.throwIfAborted()
      const model = agent.session.requestHeader?.()?.config.model ?? agent.options?.model
      const limit = ctx.get?.('codexLive')?.entry(model)?.truncation_policy
      const run = {
        outputTokens: limit?.mode === 'tokens' && limit.limit > 0 ? limit.limit : undefined,
        id: next++, tty: args.tty, controller: new AbortController(), text: '',
        ready: Promise.withResolvers(),
      }
      runs.set(run.id, run)
      run.done = launch(ctx, exec, args, run).then(result => {
        run.result = result
      }, error => {
        run.failure = error ?? new Error('Command failed')
        run.ready.resolve()
      })
      return poll(runs, run, args, exec.signal)
    },
  }))
  ctx.tools.register(defineTool({
    name: 'write_stdin',
    description: 'Send exact text to a tty command, or pass empty chars to poll any command. Returns only new output.',
    parameters: {
      session_id: { type: 'integer', required: true },
      chars: { type: 'string', required: true },
      ...waitParameters,
    },
    output,
    async execute(args, exec) {
      const runs = owners.get(await authorize(exec))
      checkArgs(args)
      const run = runs?.get(args.session_id)
      if (!run || run.busy) throw new ToolArgsError(['Unknown or busy session_id'])
      return poll(runs, run, args, exec.signal)
    },
  }))
}
