import { randomUUID } from 'node:crypto'

import { defineTool } from '@deepseek-ai/dsh-tools'

import { readCodexAuth } from './auth.js'
import { assertOwner } from './owner.js'

export const inject = ['tools', 'codexLive', 'attachments', 'fs', 'workingDirectory']
const MAX_BYTES = 12 * 1024 * 1024

// DSH currently has no audio content block. Keep the bytes out of the
// transcript, attaching them only to the originating tool's visible result.
const clips = new Map()

export function withAudio(options) {
  return {
    ...options,
    async onPayload(body, model) {
      const replacement = await options?.onPayload?.(body, model)
      const payload = replacement === undefined ? body : replacement
      const clip = clips.get(options?.sessionId)
      if (!clip || clip.model !== model.id || clip.route !== model.provider) return payload
      for (const item of payload.input ?? []) {
        if (item.type !== 'function_call_output' && item.type !== 'custom_tool_call_output') continue
        const output = typeof item.output === 'string' ? [{ type: 'input_text', text: item.output }] : item.output
        if (!Array.isArray(output) || !output.some(part => part.type === 'input_text' && part.text.includes(clip.marker))) continue
        if (output.some(part => part.type === 'input_audio')) break
        await assertOwner(clip.session, clip.agents)
        item.output = [...output, { type: 'input_audio', audio_url: clip.url }]
        break
      }
      return payload
    },
  }
}

async function localSession(exec) {
  if (exec.host || !exec.agent) throw new Error('Codex media requires a local agent')
  await assertOwner(exec.agent.session, exec.agent.ctx.get?.('agents'))
  return exec.agent.session
}

function mediaType(data) {
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  const tag = bytes.toString('latin1', 0, 4)
  if (tag === '\x89PNG') return 'image/png'
  if (tag.startsWith('\xff\xd8\xff')) return 'image/jpeg'
  if (tag === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
  if (tag === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WAVE') return 'audio/wav'
  if (tag.startsWith('ID3') || (bytes[0] === 255 && (bytes[1] & 0xe0) === 0xe0)) return 'audio/mpeg'
  throw new Error('Expected a PNG, JPEG, WebP, WAV or MP3 file')
}

function dataUrl(data, kind) {
  const type = mediaType(data)
  if (!type.startsWith(kind + '/')) throw new Error('Expected ' + kind + ' input')
  return 'data:' + type + ';base64,' + Buffer.from(data).toString('base64')
}

async function readInput(ctx, exec, path, kind) {
  const session = await localSession(exec)
  if (!path.trim()) throw new Error('An input path is required')
  const { signal, agent } = exec
  const cwd = await ctx.workingDirectory.ensure(agent, signal)
  const target = await ctx.fs.resolve(path, { cwd, signal })
  const info = await ctx.fs.stat(target, signal)
  if (info?.type !== 'file') throw new Error('Expected a regular file')
  const resolved = ctx.fs.processPath(target)
  const attached = Boolean(resolved) && session.deriveMessages().some(message => message.role === 'user'
    && Array.isArray(message.content) && message.content.some(part =>
      (part.type === 'file' && ctx.attachments.fileHostPath(part.attachment) === resolved)
      || (part.type === 'image' && ctx.attachments.imageHostPath(part.attachment) === resolved)))
  if (!attached) {
    const decision = await ctx.get('approval')?.request({
      agent, signal, toolName: exec.name, callId: exec.callId,
      reason: 'Send this file to the Codex backend for ' + kind + ' processing? ' + target.displayPath,
    })
    if (decision !== 'allowed-once') throw new Error('File upload was not approved')
  }
  return dataUrl(await ctx.fs.readBytes(target, signal, MAX_BYTES), kind)
}

async function imageReferences(ctx, exec, args) {
  const paths = args.referenced_image_paths ?? []
  const count = args.num_last_images_to_include
  if (count !== undefined && paths.length) throw new Error('Choose paths or recent images, not both')
  if (paths.length > 5 || count !== undefined && (count < 1 || count > 5)) throw new Error('Use 1 to 5 reference images')
  const images = []
  if (count !== undefined) {
    const refs = exec.agent.session.deriveMessages().flatMap(message =>
      Array.isArray(message.content) ? message.content.filter(part => part.type === 'image').map(part => part.attachment) : []
    ).slice(-count)
    if (refs.length !== count) throw new Error('Missing recent image attachments')
    for (const ref of refs) {
      const image = await ctx.attachments.readImage(ref, exec.signal)
      images.push({ image_url: dataUrl(image.data, 'image') })
    }
  }
  for (const path of paths) images.push({ image_url: await readInput(ctx, exec, path, 'image') })
  return images
}

async function generate(ctx, exec, args) {
  const session = await localSession(exec)
  if (!args.prompt.trim()) throw new Error('Image prompt is required')
  const images = await imageReferences(ctx, exec, args)
  const { codexHome, baseUrl, resolveToken } = ctx.codexLive
  const auth = await readCodexAuth(codexHome)
  const token = await resolveToken()
  const root = baseUrl.replace(/\/+$/, '').replace(/\/codex$/, '')
  const endpoint = images.length ? 'edits' : 'generations'
  await assertOwner(session, exec.agent.ctx.get?.('agents'))
  const response = await fetch(root + '/codex/images/' + endpoint, {
    method: 'POST', signal: exec.signal, redirect: 'error',
    headers: {
      authorization: 'Bearer ' + token,
      ...(auth?.accountId && auth.token === token ? { 'chatgpt-account-id': auth.accountId } : {}),
      'content-type': 'application/json', originator: 'dsh-codex-live', 'x-codex-image-turn-id': randomUUID(),
    },
    body: JSON.stringify({
      model: 'gpt-image-2', prompt: args.prompt, quality: 'auto', size: 'auto',
      background: args.transparent_background ? 'transparent' : 'auto',
      ...(images.length ? { images } : {}),
    }),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error('Codex image ' + endpoint + ' failed (HTTP ' + response.status + ')')
  }
  const encoded = (await response.json()).data?.[0]?.b64_json
  if (!encoded) throw new Error('No image in Codex response')
  const data = Buffer.from(encoded, 'base64')
  const type = mediaType(data)
  if (!type.startsWith('image/')) throw new Error('Unexpected Codex image format')
  const image = await ctx.attachments.saveImage({ data, mediaType: type, name: 'codex-' + randomUUID() + '.' + type.slice(6) })
  // Preview negotiation must not turn a successful, billable request into
  // an apparent failure that the model might retry.
  const config = session.requestHeader()?.config
  const provider = config?.provider ?? exec.agent.options.provider
  const model = config?.model ?? exec.agent.options.model
  let info
  try {
    info = await ctx.get('llm')?.resolveModelInfo(provider, model, exec.signal)
  } catch {
    ctx.logger.warn('codex-live: generated image saved, model preview capability unavailable')
  }
  const path = ctx.attachments.imageHostPath(image)
  return { image, preview: info?.inputModalities?.includes('image') ?? false, ...(path ? { path } : {}) }
}

async function audioRoute(live, exec) {
  const session = await localSession(exec)
  const config = session.requestHeader()?.config
  const provider = config?.provider ?? exec.agent.options.provider
  const model = config?.model ?? exec.agent.options.model
  if (provider !== live.route || !live.entry(model)?.input_modalities?.includes('audio')) return
  return { session, model, route: provider, agents: exec.agent.ctx.get?.('agents') }
}

function keepClip(exec, selection, url) {
  const { session } = selection
  const marker = '[Codex audio ' + randomUUID() + ']'
  const id = String(session.id)
  if (clips.get(id)?.session !== session) {
    exec.agent.ctx.effect(() => () => {
      if (clips.get(id)?.session === session) clips.delete(id)
    }, 'codex-live audio')
  }
  clips.set(id, { ...selection, marker, url })
  return marker
}

// An optional bridge for trusted tools such as video_view, which already
// hold media bytes and do not need another filesystem upload.
export async function queueAudio(live, exec, data) {
  const selection = await audioRoute(live, exec)
  if (!selection || data.byteLength > MAX_BYTES) return
  let url
  try {
    url = dataUrl(data, 'audio')
  } catch {
    return
  }
  return keepClip(exec, selection, url)
}

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'imagegen',
    description: 'Generate an image or edit 1–5 supplied images with Codex. Use only for an explicit request. Costs account quota. Return the saved attachment to the user. Uploaded references go to Codex.',
    parameters: {
      prompt: { type: 'string', required: true },
      transparent_background: { type: 'boolean' },
      referenced_image_paths: { type: 'array', items: { type: 'string' } },
      num_last_images_to_include: { type: 'integer', description: 'Use recent chat images instead of paths.' },
    },
    timeoutMs: 300_000,
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        image: { type: 'object', required: true, additionalProperties: true },
        preview: { type: 'boolean', required: true },
        path: { type: 'string' },
      } },
      render: (_, value) => [
        { type: 'text', text: 'Generated image: ' + (value.path ?? value.image.attachmentId) },
        ...(value.preview ? [{ type: 'image', attachment: value.image }] : []),
      ],
    },
    execute: (args, exec) => generate(ctx, exec, args),
  }))

  ctx.tools.register(defineTool({
    name: 'read_audio',
    description: 'Send one WAV or MP3 (up to 12 MiB) to an audio-capable codex-live model. Print the returned text in your program output. Only the latest clip remains active.',
    parameters: { file_path: { type: 'string', required: true } },
    output: {
      schema: { type: 'string' },
      render: (_, text) => [{ type: 'text', text }],
    },
    async execute(args, exec) {
      const selection = await audioRoute(ctx.codexLive, exec)
      if (!selection) throw new Error('The selected model does not declare native audio input on this Codex route')
      return keepClip(exec, selection, await readInput(ctx, exec, args.file_path, 'audio'))
    },
  }))
}
