import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { apply, Config } from './index.js'
import { apply as install } from './tools.js'

function harness(t, config = {}, services = {}) {
  const tools = new Map()
  const ctx = {
    inject(keys, callback) { if (keys.every(key => this[key])) callback(this) },
    get: key => services[key],
    effect(fn) { t.after(fn()) },
    on() {},
    provide(key, value) { this[key] = value },
    tools: { register: tool => tools.set(tool.name, tool) },
    ...services,
  }
  apply(ctx, Config(config))
  install(ctx)
  const agent = { session: { readEvents: async () => [] } }
  const run = (name, args, caller = agent) => tools.get(name).execute(args, {
    name, agent: caller, signal: AbortSignal.timeout(5000),
  })
  return { tools, run, agent }
}

test('discovery is lazy and exposes only the configured connectors', async t => {
  const { run } = harness(t, { codex: 'does-not-exist' })
  const reply = await run('codex_apps_list', {})
  assert.deepEqual(JSON.parse(reply.content[0].text), ['connector_openai_audiogen', 'connector_openai_video_tool'])
  await assert.rejects(run('codex_apps_call', { connectorId: 'connector_openai_audiogen', name: 'sound.future' }), /disabled/)
  await assert.rejects(run('codex_apps_list', { connectorId: 'mail' }), /disabled/)
})

test('empty configuration disables apps and the local fallback independently', t => {
  assert.deepEqual([...harness(t, { connectors: [] }).tools.keys()], ['local_video'])
  assert.deepEqual([...harness(t, { connectors: [], localVideo: false }).tools.keys()], [])
})

test('a remote participant anywhere in session history prevents local account use', async t => {
  const { run } = harness(t)
  const session = { readEvents: async () => [
    { type: 'agent/inbox/spliced', data: { inserted: [{ source: { principal: { kind: 'viewer' } } }] } },
    { type: 'agent/inbox/spliced', data: { inserted: [{ source: { kind: 'user' } }] } },
  ] }
  await assert.rejects(run('codex_apps_list', {}, { session }), /owner session/)
})

test('calls use per-agent threads, filter connector identity and require approval for custom actions', { skip: process.platform === 'win32' }, async t => {
  const codexHome = await mkdtemp(join(tmpdir(), 'codex-apps-'))
  t.after(() => rm(codexHome, { recursive: true, force: true }))
  const codex = join(codexHome, 'codex')
  await writeFile(join(codexHome, 'auth.json'), '{}')
  await writeFile(codex, `#!/usr/bin/env node
const rl = require('node:readline').createInterface({input:process.stdin})
let count = 0
rl.on('line', line => {
  const { id, method, params } = JSON.parse(line)
  if (!id) return
  const result = {
    initialize: {},
    'thread/start': {thread:{id:'agent-' + (method === 'thread/start' ? ++count : count)}},
    'mcpServerStatus/list': {data:[{name:'codex_apps',tools:{
      send:{_meta:{connector_id:'mail'},inputSchema:{type:'object'}},
      blocked:{_meta:{connector_id:'other'}},
      upload:{_meta:{connector_id:'mail','openai/fileParams':['path']}},
      media:{_meta:{connector_id:'mail'}},
    }}]},
    'mcpServer/tool/call': {content:params.tool === 'media'
      ? [{type:'resource_link',name:'track.wav',size:48,_meta:{'openai/downloadUrl':'https://invalid.example/signed-secret'}},
        {type:'text',text:'Task ID: caller-test'}, {type:'audio',data:'YWJj',mimeType:'audio/wav'}]
      : [{type:'text',text:params.threadId}]}
  }[method]
  console.log(JSON.stringify({id,result}))
})
`, { mode: 0o700 })
  let approval = 'denied'
  const { run, agent } = harness(t, { codexHome, codex, connectors: [{ connectorId: 'mail', tools: ['send', 'blocked', 'media', 'upload'] }] },
    {
      approval: { request: async ({ reason }) => reason.startsWith('Upload') ? 'denied' : approval },
      workingDirectory: { ensure: () => '/tmp' },
      fs: { resolve: () => ({ displayPath: 'voice.wav' }), processPath: () => '/tmp/voice.wav' },
      attachments: { saveFile: async ({ data }) => ({ bytes: data.length }), fileHostPath: () => '/tmp/audio.wav' },
    })
  agent.session.deriveMessages = () => []
  const input = { connectorId: 'mail', name: 'send' }
  assert.deepEqual(JSON.parse((await run('codex_apps_list', { connectorId: 'mail' })).content[0].text), ['send', 'upload', 'media'])
  await assert.rejects(run('codex_apps_call', input), /not approved/)
  approval = 'allowed-once'
  const first = await run('codex_apps_call', input)
  assert.deepEqual(await run('codex_apps_call', input), first)
  assert.notDeepEqual(await run('codex_apps_call', input, { ...agent }), first)
  await assert.rejects(run('codex_apps_call', { ...input, name: 'blocked' }), /unavailable/)
  await assert.rejects(run('codex_apps_call', { ...input, name: 'upload', arguments: { path: 'voice.wav' } }), /not approved/)
  const { content } = await run('codex_apps_call', { ...input, name: 'media' })
  assert.match(content[0].text, /Do not regenerate/)
  assert.match(content[1].text, /Task ID: caller-test/)
  assert.equal(content[2].attachment.bytes, 3)
  assert.doesNotMatch(JSON.stringify(content), /signed-secret|YWJj/)
})
