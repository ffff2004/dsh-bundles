import { materialize, snapshot, upload } from './files.js'
import { extract } from './local-video.js'

export const inject = ['tools']
export function apply(ctx) {
  ctx.inject(['codexApps'], inner => { inner.codexApps.register(inner) })
}

async function owner(ctx, exec, seen = new Set()) {
  if (exec.host || !exec.agent?.session) throw new Error('Codex Apps requires a local owner session')
  const session = exec.agent.session
  if (seen.has(session)) throw new Error('Cannot verify Codex Apps session lineage')
  seen.add(session)
  if (session.header?.origin === 'subagent') {
    await owner(ctx, { agent: ctx.get('agents')?.get(session.header.parentSession) }, seen)
  }
  const events = await session.readEvents()
  for (const event of events) {
    if (event.type !== 'agent/inbox/spliced') continue
    for (const message of event.data.inserted) {
      const principal = message.source?.principal
      if (principal && principal.kind !== 'owner') throw new Error('Codex Apps requires an owner session')
    }
  }
}

async function confirm(ctx, exec, reason) {
  const decision = await ctx.get('approval')?.request({
    agent: exec.agent, signal: exec.signal, toolName: exec.name, callId: exec.callId, reason,
  })
  if (decision !== 'allowed-once') throw new Error('Codex Apps operation was not approved')
}

const output = {
  schema: { type: 'object', required: ['content'], properties: { content: { type: 'array', items: {} } } },
  render: (_, value) => value.content.map(block => {
    if (block.type === 'text') return block
    if (block.type === 'image' && block.preview) return { type: 'image', attachment: block.attachment }
    return { type: 'text', text: JSON.stringify(block) }
  }),
}

function tool(ctx, name, description, properties, required, run) {
  ctx.tools.register({
    name, description, parameters: { type: 'object', properties, required, additionalProperties: false },
    output, timeoutMs: 600000,
    async execute(args, exec) {
      await owner(ctx, exec)
      return run(args, exec)
    },
  })
}

function text(value) {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] }
}

const withoutAdditionalApproval = new Map([
  ['connector_openai_audiogen', new Set(['sound.generate_audio', 'sound.extend_audio',
    'sound.list_voices', 'sound.get_voice', 'sound.get_audio_result', 'sound.list_generations'])],
  ['connector_openai_video_tool', new Set(['video_understanding.get_metadata', 'video_understanding.video_view',
    'video_understanding.video_tool_info'])],
])

export function register(ctx, { allowed, connect, localVideo }) {
  if (localVideo) tool(ctx, 'local_video',
    'Use local FFmpeg to extract up to 12 frames and optional audio without uploading to Apps. Output media may be sent to your model. Times in seconds.',
    { path: { type: 'string' }, start: { type: 'number' }, seconds: { type: 'number' }, frames: { type: 'integer' }, audio: { type: 'boolean' } },
    ['path'], async (args, exec) => {
      const file = await snapshot(ctx, exec, args.path, 'Extract video with local FFmpeg for model inspection?', confirm)
      return materialize(ctx, exec, await extract(file.data, args, exec.signal))
    })
  if (!allowed.size) return
  const connectorId = { type: 'string', enum: [...allowed.keys()] }
  const name = { type: 'string', description: 'Exact tool name from codex_apps_list' }
  tool(ctx, 'codex_apps_list',
    'Discover enabled ChatGPT Apps. Omit connectorId for connector IDs. Supply connectorId for tools, then name for the live input schema. Sound uses connector_openai_audiogen, Video Understanding uses connector_openai_video_tool.',
    { connectorId, name }, [], async (args, exec) => {
      if (!args.connectorId) return text([...allowed.keys()])
      if (!allowed.has(args.connectorId)) throw new Error('Connector disabled')
      return connect().use(exec.agent, exec.signal, async ({ list }) => {
        const entries = (await list(args.connectorId)).filter(([key]) => allowed.get(args.connectorId).has(key))
        if (!args.name) return text(entries.map(([key]) => key))
        const info = entries.find(([key]) => key === args.name)?.[1]
        if (!info) throw new Error('Tool unavailable or disabled')
        return text({ description: info.description ?? '', inputSchema: info.inputSchema, localFileFields: info._meta['openai/fileParams'] ?? [] })
      })
    })
  tool(ctx, 'codex_apps_call',
    'Call an enabled ChatGPT App using a discovered schema. Only generate on explicit user request. File fields upload local paths to OpenAI. Save the task ID and get_audio_result if pending, never repeat a generation to check status. For video, get_metadata then pass its source_ref to video_view. Print returned audio marker text. Use the program image display API for returned frames. Files are already saved. Use present for final deliverables when available.',
    { connectorId, name, arguments: { type: 'object', additionalProperties: true } }, ['connectorId', 'name'], async (args, exec) => {
      const { connectorId, name } = args
      if (!allowed.get(connectorId)?.has(name)) throw new Error('Connector or tool disabled')
      const bridge = connect()
      return bridge.use(exec.agent, exec.signal, async session => {
        const found = (await session.list(connectorId)).find(([key]) => key === name)
        if (!found) throw new Error('Tool unavailable on this account')
        const values = { ...args.arguments }
        if (!withoutAdditionalApproval.get(connectorId)?.has(name)) {
          await confirm(ctx, exec, `Call ${connectorId} / ${name}? ${JSON.stringify(values)}`)
        }
        for (const field of found[1]._meta['openai/fileParams'] ?? []) {
          if (!Object.hasOwn(values, field) || values[field] == null) continue
          const send = async path => {
            const file = await snapshot(ctx, exec, path, `Upload to ${connectorId} / ${name}?`, confirm)
            await owner(ctx, exec)
            return upload({ ...session, codexHome: bridge.config.codexHome, file, signal: exec.signal,
              connectorId, tool: name, model: exec.agent.session.requestContext()?.model })
          }
          const value = values[field]
          if (Array.isArray(value)) {
            values[field] = []
            for (const path of value) values[field].push(await send(path))
          } else values[field] = await send(value)
        }
        await owner(ctx, exec)
        const result = await session.call(name, values)
        if (result.isError) session.uploads.clear()
        return materialize(ctx, exec, result)
      })
    })
}
