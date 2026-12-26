import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import SystemPrompt, { renderContextSnapshot, renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import * as Runtime from './runtime.js'
import * as Workspace from './context.js'
import * as Skills from './skills.js'
import * as Ptc from './ptc.js'
import * as Preset from './preset.js'
import { createModes } from './mode.js'

async function fixture(t, plugins = [Preset, Ptc, Workspace, Skills]) {
  const home = await mkdtemp(join(tmpdir(), 'codex-mode-'))
  const ctx = new Context()
  t.after(async () => {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true })
  })
  await writeFile(join(home, 'AGENTS.md'), 'global')
  await writeFile(join(home, 'config.toml'), 'model_reasoning_effort="high"\nmodel_verbosity="medium"')
  const entries = new Map()
  const modes = createModes()
  ctx.provide('codexLive', { route: 'custom', codexHome: home, entry: id => entries.get(id), bind: modes.bind })
  ctx.provide('skills', { registerProvider() {} })
  ctx.provide('agents', new Map())
  ctx.provide('tools', {})
  ctx.provide('workingDirectory', { host() {}, ensure: () => '/repo/sub' })
  const files = new Map([
    ['/repo/.git', ''], ['/repo/AGENTS.md', 'root'], ['/repo/sub/AGENTS.md', 'shadowed'],
    ['/repo/sub/AGENTS.override.md', 'override {{literal}}'], ['/repo/CLAUDE.md', 'excluded'],
  ])
  ctx.provide('fs', {
    resolve: path => path,
    stat: path => files.has(path) ? { type: 'file' } : undefined,
    streamText: path => [files.get(path)],
  })
  ctx.provide('sessionProjections', { register: async () => ({}) })
  await ctx.plugin(SystemPrompt, {})
  ctx.systemPrompt.section({ name: 'tools:ptc-only', order: 0, text: 'run_code' })
  ctx.systemPrompt.section({ name: 'tools:sdk', order: 1, text: 'exec_command()' })
  const scope = { agent: 'codex' }
  const scoped = createScope(ctx, scope).ctx
  await scoped.plugin(Runtime)
  for (const plugin of plugins) await scoped.plugin(plugin)
  const events = []
  const agent = { ctx: scoped, session: { id: 'test', readEvents: offset => events.slice(offset) } }
  const assemble = (model, provider = 'custom', reasoningEffort) =>
    ctx.systemPrompt.assemble({ scope, agent, modelSelection: { model, provider, reasoningEffort } })
  const update = (slug, text) => entries.set(slug, {
    slug, model_messages: { instructions_template: text }, web_search_tool_type: 'text_and_image',
    supported_reasoning_levels: [{ effort: 'high' }], default_reasoning_level: 'low',
  })
  return { assemble, update, events, modes, agent, agents: ctx.agents }
}

test('Codex mode keeps literal model instructions per session and separates project guidance', async t => {
  const { update, assemble } = await fixture(t)
  update('a', 'Original {{literal}} functions.exec\n# Plugins and Apps\nunavailable\n# New section\nKeep this')
  const first = await assemble('a')
  assert.match(renderPrompt(first), /Original {{literal}}.*Keep this.*run_code.*exec_command/s)
  assert.doesNotMatch(renderPrompt(first), /functions\.exec|unavailable|override {{literal}}/)
  assert.equal(renderPrompt(first).split('exec_command()').length - 1, 1)
  assert.match(renderContextSnapshot(first), /global.*root.*override {{literal}}/s)
  assert.doesNotMatch(renderContextSnapshot(first), /shadowed|excluded/)
  update('a', 'Refreshed')
  assert.equal(renderPrompt(await assemble('a')), renderPrompt(first))
  update('b', 'Second')
  assert.match(renderPrompt(await assemble('b')), /Second/)
  assert.match(renderPrompt(await assemble('a')), /Refreshed/)
})

test('Codex mode rejects other providers, missing instructions and non-owner steering', async t => {
  const { update, assemble, events } = await fixture(t)
  update('a', 'Test')
  update('b', '')
  await assert.rejects(assemble('a', 'other'), /requires provider custom/)
  await assert.rejects(assemble('b'), /Missing Codex instructions/)
  await assemble('a')
  events.push({ type: 'agent/inbox/spliced', data: { inserted: [{ source: { principal: { kind: 'guest' } } }] } })
  await assert.rejects(assemble('a'), /owner/)
})

test('mode request preferences are scoped and explicit DSH effort wins', async t => {
  const { assemble, update, modes } = await fixture(t)
  update('a', 'Test')
  await assemble('a')
  const payload = sessionId => modes.options({ id: 'a' }, { sessionId }).onPayload?.({ reasoning: { effort: 'medium' } })
  assert.equal(payload('unrelated'), undefined)
  const body = await payload('test')
  assert.equal(body.reasoning.effort, 'high')
  assert.equal(body.text.verbosity, 'medium')
  assert.equal(body.tools[0].type, 'web_search')
  await assemble('a', 'custom', 'medium')
  assert.equal((await payload('test')).reasoning.effort, 'medium')
})

test('a subagent cannot use private Codex instructions without owner ancestry', async t => {
  const { update, assemble, agent, agents } = await fixture(t)
  update('a', 'Private')
  agent.session.header = { origin: 'subagent', parentSession: 'parent' }
  await assert.rejects(assemble('a'), /owner/)
  agents.set('parent', { session: { readEvents: () => [] } })
  assert.match(renderPrompt(await assemble('a')), /Private/)
})

test('model instructions and request settings work without workspace or skill plugins', async t => {
  const { assemble, update, modes } = await fixture(t, [Preset])
  update('a', 'Model guidance functions.exec')
  const result = await assemble('a')
  assert.match(renderPrompt(result), /Model guidance functions\.exec/)
  assert.doesNotMatch(renderPrompt(result), /run_code|exec_command/)
  assert.doesNotMatch(renderContextSnapshot(result), /global|override|Working directory/)
  const body = await modes.options({ id: 'a' }, { sessionId: 'test' }).onPayload({})
  assert.equal(body.reasoning.effort, 'high')
})

test('workspace can accompany the host prompt while mode still guards the provider', async t => {
  const { assemble, update } = await fixture(t, [Workspace])
  update('a', 'Model guidance functions.exec')
  const result = await assemble('a')
  assert.match(renderContextSnapshot(result), /global.*root.*override/s)
  assert.doesNotMatch(renderPrompt(result), /Model guidance/)
  await assert.rejects(assemble('a', 'other'), /requires provider/)
})
