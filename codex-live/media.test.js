import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import test from 'node:test'

import { apply, queueAudio, withAudio } from './media.js'

const wav = Buffer.from('RIFF....WAVEfmt ')
const png = Buffer.from('iVBORw0KGgo=', 'base64')

function harness(t, { owner = true, audio = true, attachments = [] } = {}) {
  const model = { provider: 'test-route', id: 'test-model' }
  const session = {
    id: randomUUID(),
    readEvents: () => owner ? [] : [{
      type: 'agent/inbox/spliced', data: { inserted: [{ source: { principal: { kind: 'remote' } } }] },
    }],
    deriveMessages: () => [{ role: 'user', content: attachments }],
    requestHeader: () => ({ config: { provider: model.provider, model: model.id } }),
  }
  const exec = {
    agent: { session, ctx: { effect: fn => t.after(fn()) } },
    signal: new AbortController().signal,
  }
  const tools = {}
  const ctx = {
    tools: { register: tool => { tools[tool.name] = tool } },
    workingDirectory: { ensure: () => '/work' },
    fs: {
      resolve: path => ({ displayPath: path }), stat: () => ({ type: 'file' }),
      processPath: target => target.displayPath, readBytes: () => wav,
    },
    attachments: {
      fileHostPath: ref => ref.path,
      saveImage: ({ data, mediaType }) => ({ attachmentId: 'saved', mediaType, bytes: data.length }),
      imageHostPath: () => '/attachments/saved.png',
      readImage: () => ({ data: png }),
    },
    get: name => name === 'llm' ? { resolveModelInfo: () => ({ inputModalities: ['image'] }) } : undefined,
    codexLive: {
      entry: () => ({ input_modalities: audio ? ['audio'] : ['image'] }),
      route: model.provider, codexHome: tmpdir() + '/' + randomUUID(),
      baseUrl: 'https://test.invalid/backend-api', resolveToken: () => 'fake',
    },
  }
  apply(ctx)
  return { ctx, tools, exec, model, sessionId: session.id }
}

test('imagegen chooses generation or editing, returning a durable preview', async t => {
  const { tools, exec } = harness(t, { attachments: [{ type: 'image', attachment: { attachmentId: 'input' } }] })
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body) })
    return Response.json({ data: [{ b64_json: png.toString('base64') }] })
  })
  const result = await tools.imagegen.execute({ prompt: 'blue dot' }, exec)
  assert.equal(requests[0].url, 'https://test.invalid/backend-api/codex/images/generations')
  assert.equal(requests[0].body.images, undefined)
  assert.equal(tools.imagegen.output.render({}, result)[1].attachment.attachmentId, 'saved')
  const edit = { prompt: 'make transparent', num_last_images_to_include: 1, transparent_background: true }
  await tools.imagegen.execute(edit, exec)
  assert.equal(requests[1].url, 'https://test.invalid/backend-api/codex/images/edits')
  assert.equal(requests[1].body.background, 'transparent')
  assert.match(requests[1].body.images[0].image_url, /^data:image\/png;base64,/)
  await assert.rejects(tools.imagegen.execute({ ...edit, referenced_image_paths: ['x'] }, exec), /both/)
  assert.equal(requests.length, 2)
})

test('media rejects non-owners, unavailable approval and unsupported audio before reading bytes', async t => {
  for (const [opts, expected] of [[{ owner: false }, /owner/], [{}, /not approved/], [{ audio: false }, /native audio/]]) {
    const { tools, exec, ctx } = harness(t, opts)
    ctx.fs.readBytes = () => assert.fail('must not read')
    await assert.rejects(tools.read_audio.execute({ file_path: '/tmp/x' }, exec), expected)
    if (opts.audio !== false) {
      await assert.rejects(tools.imagegen.execute({ prompt: 'edit', referenced_image_paths: ['/tmp/x'] }, exec), expected)
    }
  }
})

test('audio follows visible tool results only for the requesting session, provider and model', async t => {
  const path = '/attachment/clip'
  const { ctx, tools, exec, model, sessionId } = harness(t, { attachments: [{ type: 'file', attachment: { path } }] })
  const marker = await tools.read_audio.execute({ file_path: path }, exec)
  assert.ok(!marker.includes(wav.toString('base64')))
  const send = async (id, modelInfo, text) => {
    const options = withAudio({ sessionId: id, onPayload: () => ({ input: [{ type: 'function_call_output', output: text }] }) })
    return (await options.onPayload({}, modelInfo)).input[0].output
  }
  assert.equal(await send('other', model, marker), marker)
  assert.equal(await send(sessionId, { ...model, id: 'other' }, marker), marker)
  assert.equal(await send(sessionId, { ...model, provider: 'other' }, marker), marker)
  const output = await send(sessionId, model, marker)
  assert.deepEqual(output[1], { type: 'input_audio', audio_url: 'data:audio/wav;base64,' + wav.toString('base64') })
  const next = await queueAudio(ctx.codexLive, exec, wav)
  assert.equal(await send(sessionId, model, marker), marker)
  assert.deepEqual(await send(sessionId, model, next), [{ type: 'input_text', text: next }, output[1]])
})
