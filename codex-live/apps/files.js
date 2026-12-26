import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const limit = 512 * 1024 * 1024

async function checked(url, options) {
  const result = await fetch(url, { ...options, redirect: 'error' })
  if (!result.ok) {
    await result.body?.cancel()
    throw new Error(`Codex file transfer failed (HTTP ${result.status})`)
  }
  return result
}

export async function snapshot(ctx, exec, path, operation, confirm) {
  if (typeof path !== 'string' || !path.trim()) throw new Error('Expected a local file path')
  const { agent, signal } = exec
  const cwd = await ctx.workingDirectory.ensure(agent, signal)
  const target = await ctx.fs.resolve(path, { cwd, signal })
  const local = ctx.fs.processPath(target)
  const attached = Boolean(local) && agent.session.deriveMessages().some(message => message.role === 'user'
    && Array.isArray(message.content) && message.content.some(block =>
      block.type === 'file' && ctx.attachments.fileHostPath(block.attachment) === local))
  if (!attached) await confirm(ctx, exec, operation + ' ' + target.displayPath)
  const data = Buffer.from(await ctx.fs.readBytes(target, signal, limit))
  if (!data.length) throw new Error('Empty media file')
  return { data, name: basename(path), digest: createHash('sha256').update(data).digest('hex') }
}

export async function upload({ codexHome, file, signal, uploads, checkAccount, threadId, connectorId, tool, model }) {
  const { data, name, digest } = file
  const key = JSON.stringify([connectorId, tool, digest, name])
  const cached = uploads.get(key)
  if (cached && cached.until > Date.now()) return cached.value
  const auth = JSON.parse(await readFile(join(codexHome, 'auth.json'), 'utf8'))
  await checkAccount()
  const { account_id: account, access_token: token } = auth.tokens ?? {}
  if (!account || !token) throw new Error('Codex file upload requires ChatGPT login')
  const post = async (path, body) => (await checked('https://chatgpt.com/backend-api/files' + path, {
    method: 'POST', signal, body: JSON.stringify(body),
    headers: { Authorization: 'Bearer ' + token, 'ChatGPT-Account-Id': account, 'Content-Type': 'application/json' },
  })).json()
  const created = await post('', {
    file_name: name, file_size: data.length, use_case: 'codex',
    codex_connector_id: connectorId, codex_action_name: tool, codex_thread_id: threadId, codex_model: model,
  })
  if (new URL(created.upload_url).protocol !== 'https:' || !/^file[-_][\w-]+$/.test(created.file_id)) {
    throw new Error('Invalid Codex upload reservation')
  }
  const put = await checked(created.upload_url, {
    method: 'PUT', signal, body: data, headers: { 'x-ms-blob-type': 'BlockBlob', ...created.upload_headers },
  })
  await put.body?.cancel()
  for (let retry = 0; retry < 60; retry++) {
    const result = await post('/' + created.file_id + '/uploaded', {})
    if (result.status === 'success' && result.download_url) {
      const value = { file_id: created.file_id, download_url: result.download_url }
      uploads.set(key, { value, until: Date.now() + 300000 })
      return value
    }
    if (result.status !== 'retry') break
    await delay(500, undefined, { signal })
  }
  throw new Error('Codex upload was not finalized')
}

async function download(block, signal) {
  const url = new URL(block._meta['openai/downloadUrl'])
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.oaiusercontent.com') || url.port ||
      !Number.isSafeInteger(block.size) || block.size < 1 || block.size > limit) throw new Error('Unsupported media download')
  const response = await checked(url, { signal })
  const bytes = Buffer.alloc(block.size)
  let offset = 0
  for await (const chunk of response.body) {
    if (offset + chunk.length > bytes.length) throw new Error('Unexpected media length')
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  if (offset !== bytes.length) throw new Error('Incomplete media download')
  return bytes
}

export async function materialize(ctx, exec, result) {
  const content = []
  let preview = false
  if (result.content.some(block => block.type === 'image')) {
    const selection = exec.agent.session.requestContext?.() ?? exec.agent.options
    try {
      const info = await ctx.get('llm')?.resolveModelInfo(selection.provider, selection.model, exec.signal)
      preview = info?.inputModalities?.includes('image') ?? false
    } catch {
      exec.signal.throwIfAborted()
    }
  }
  for (const block of result.content) {
    if (block.type === 'text') {
      content.push({ type: 'text', text: block.text.replace(/https?:\/\/[^\s"]*oaiusercontent\.com[^\s"]*/gi, '[private download]') })
      continue
    }
    if (result.isError) continue
    const store = ctx.get('attachments')
    if (!store) throw new Error('DSH attachment storage is unavailable')
    if (block.type === 'image') {
      const attachment = await store.saveImage({ data: Buffer.from(block.data, 'base64'), mediaType: block.mimeType })
      content.push({ type: 'image', attachment, preview, path: store.imageHostPath(attachment) ?? null })
    } else if (block.type === 'audio' || (block.type === 'resource_link' && block._meta?.['openai/downloadUrl'])) {
      const inline = block.type === 'audio'
      let data
      try {
        data = inline ? Buffer.from(block.data, 'base64') : await download(block, exec.signal)
      } catch {
        exec.signal.throwIfAborted()
        content.push({ type: 'text', text: 'Media download failed. Preserve the task ID and retrieve it with get_audio_result. Do not regenerate.' })
        continue
      }
      const name = inline ? (block.mimeType === 'audio/mpeg' ? 'audio.mp3' : 'audio.wav') : basename(block.name)
      const attachment = await store.saveFile({ data, name })
      content.push({ type: 'file', attachment, path: store.fileHostPath(attachment) ?? null })
      const audio = ctx.get('codexLive')
      if (inline && audio?.queueAudio) {
        const marker = await audio.queueAudio(exec, data, block.mimeType)
        if (marker) content.push({ type: 'text', text: marker })
      }
    } else {
      content.push({ type: 'text', text: `Unsupported MCP content: ${block.type}` })
    }
  }
  if (result.isError) throw new Error(content.map(item => item.text).join('\n') || 'Codex Apps tool failed')
  return { content }
}
