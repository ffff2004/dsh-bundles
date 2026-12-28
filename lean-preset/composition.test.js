import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import { Context } from '@deepseek-ai/cordis'
import { Config as agentInstructionsConfig } from '@deepseek-ai/dsh-agent-instructions'
import { resolveConfig as resolvePrunerConfig } from '@deepseek-ai/dsh-compaction-tool-result-pruner'
import * as Persona from '@deepseek-ai/dsh-persona'
import { createScope } from '@deepseek-ai/dsh-scope'
import { Config as skillFilesystemConfig } from '@deepseek-ai/dsh-skill-filesystem'
import SystemPrompt, { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import { Config as searchConfig } from '@deepseek-ai/dsh-tool-fs-search'
import { Config as toolSubagentConfig } from '@deepseek-ai/dsh-tool-subagent'
import { Config as toolWebConfig } from '@deepseek-ai/dsh-tool-web'
import Schema from '@deepseek-ai/schemastery'
import { parseDocument } from 'yaml'

// Preserve Loader expressions as inert values: tests must not evaluate !!js.
const document = parseDocument(await readFile(new URL('./cordis.patch.yml', import.meta.url), 'utf8'), {
  customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: value => ({ __jsExpr: value }) }],
})
assert.deepEqual(document.errors, [])
assert.deepEqual(document.warnings, [])
const patches = document.toJS()
const declarations = patches.flatMap(patch => patch.insert ?? [])
const preset = id => declarations.find(row => row.config.id === id)
const ptcRegistryName = '@deepseek-ai/dsh-tool-registry-ptc'
const ptcPromptName = '@ffff2004-dsh-packages/lean-preset/ptc-prompt'

function checkIds(rows) {
  assert.equal(new Set(rows.map(row => row.id)).size, rows.length)
  for (const row of rows) {
    assert.ok(row.id)
    if (row.group) checkIds(row.config)
  }
}

test('only inserts four independent preset declarations, without changing defaults', () => {
  assert.equal(patches.length, 1)
  assert.deepEqual(Object.keys(patches[0]), ['insert'])
  assert.deepEqual(declarations.map(row => row.config.id), ['lean', 'lean-cordis', 'lean-ptc', 'lean-cordis-ptc'])
  checkIds(declarations)
  for (const row of declarations) {
    assert.equal(row.name, '@deepseek-ai/dsh-agent-preset')
    assert.equal(row.id, `preset-${row.config.id}`)
    assert.match(row.config.id, /^[a-z0-9-]+$/)
    checkIds(row.config.plugins)
  }
  assert.equal(preset('lean').config.order, 5)
  assert.equal(preset('lean-cordis').config.order, 6)
  assert.equal(preset('lean-ptc').config.order, 7)
  assert.equal(preset('lean-cordis-ptc').config.order, 8)
})

test('all lean presets use complete personas', () => {
  for (const { config } of declarations) {
    assert.equal(config.plugins.find(row => row.id === 'persona').config.complete, true, config.id)
  }
})

test('PTC variants only change prompt assembly and the tool registry', () => {
  for (const id of ['lean', 'lean-cordis']) {
    const base = structuredClone(preset(id).config.plugins)
    base.find(row => row.id === 'persona').config.prefix += '\n\n{{lean_ptc}}'
    const ptc = preset(`${id}-ptc`).config.plugins
    assert.deepEqual(ptc, [...base,
      { id: 'tool-registry-ptc', name: ptcRegistryName },
      { id: 'ptc-prompt', name: ptcPromptName },
    ])
    assert.equal(preset(id).config.plugins.some(row => [ptcRegistryName, ptcPromptName].includes(row.name)), false)
  }
})

test('lean presets isolate complete personas and only PTC variants render current SDK guidance', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  ctx.provide('sessionProjections', { register: async () => ({}) })
  await ctx.plugin(SystemPrompt, {})
  ctx.systemPrompt.variable('model', () => 'Test')
  ctx.systemPrompt.section({ name: 'other', order: 10, text: 'Unrelated guidance' })
  const renders = new Map()
  for (const { config: { id, plugins } } of declarations) {
    const scope = { agent: id }
    const agent = createScope(ctx, scope).ctx
    await agent.plugin(Persona, plugins.find(row => row.id === 'persona').config)
    const prompt = plugins.find(row => row.id === 'ptc-prompt')
    if (prompt) await agent.plugin(await import(prompt.name))
    renders.set(id, async () => renderPrompt(await ctx.systemPrompt.assemble({ scope })))
  }
  const persona = 'You are a helpful assistant powered by the Test model.'
  assert.match(renderPrompt(await ctx.systemPrompt.assemble()), /Unrelated guidance/)
  for (const [id, render] of renders) {
    if (id.endsWith('-ptc')) await assert.rejects(render, /tools:ptc-only/)
    else assert.equal(await render(), persona, id)
  }
  ctx.systemPrompt.section({ name: 'tools:ptc-only', order: 20, text: 'Use run_code.' })
  let sdk = '  '
  ctx.systemPrompt.section({ name: 'tools:sdk', order: 30, text: () => sdk, interpolate: false })
  for (const [id, render] of renders) {
    if (id.endsWith('-ptc')) await assert.rejects(render, /tools:sdk/)
  }
  for (sdk of ['read({{literal}})', 'write()']) {
    for (const [id, render] of renders) {
      const expected = id.endsWith('-ptc') ? `${persona}\n\nUse run_code.\n\n${sdk}` : persona
      assert.equal(await render(), expected, id)
    }
  }
})

test('lean-cordis only adds official skills and Cordis management', () => {
  const base = structuredClone(preset('lean').config.plugins)
  const plugins = preset('lean-cordis').config.plugins
  const skills = plugins.find(row => row.id === 'skill-filesystem')
  assert.match(skills.config.customSkillDirs[0].__jsExpr, /dsh-agent-preset/)
  base.find(row => row.id === 'skill-filesystem').config = skills.config
  assert.deepEqual(plugins.slice(0, base.length), base)
  assert.deepEqual(plugins.slice(base.length).map(row => row.name), [
    '@deepseek-ai/dsh-tool-cordis', '@deepseek-ai/dsh-plugin-manager/tools', '@deepseek-ai/dsh-plugin-market/tools',
  ])
})

test('all lean presets provide time, search, documents and model selection', () => {
  for (const { config: { plugins } } of declarations) {
    for (const id of ['time-context', 'tool-fs-search', 'tool-document']) {
      assert.equal(plugins.find(row => row.id === id)?.name, `@deepseek-ai/dsh-${id}`)
    }
    const subagent = plugins.find(row => row.id === 'tool-subagent')
    assert.equal(subagent.config.modelSelection, true)
    assert.equal(subagent.config.modelDiscovery, true)
  }
})

test('PTC keeps compaction providers and consumers in the same isolated group', () => {
  const group = preset('lean-ptc').config.plugins.find(row => row.id === 'compaction')
  assert.equal(group.name, 'cordis:group')
  assert.equal(group.group, true)
  assert.deepEqual(group.isolate, { compaction: true, toolResultPruner: true })
  assert.deepEqual(group.config.map(row => row.id), ['compaction-basic', 'command-compact', 'tool-result-pruner'])
})

// Upstream schema contracts for the config rows these presets mount. Each
// `Config` export is a schemastery schema: resolving a row config with
// `strict = true` drops every key the schema does not declare, so a key that
// survives in the row but is missing from the resolved object is a config field
// the upstream package no longer supports.
const configSchemas = new Map([
  ['@deepseek-ai/dsh-agent-instructions', agentInstructionsConfig],
  ['@deepseek-ai/dsh-persona', Persona.Config],
  ['@deepseek-ai/dsh-skill-filesystem', skillFilesystemConfig],
  ['@deepseek-ai/dsh-tool-fs-search', searchConfig],
  ['@deepseek-ai/dsh-tool-subagent', toolSubagentConfig],
  ['@deepseek-ai/dsh-tool-web', toolWebConfig],
])

// The pruner exports no schemastery schema; its own resolver throws on unknown keys.
const prunerName = '@deepseek-ai/dsh-compaction-tool-result-pruner'

// Rows whose config carries a Loader expression cannot be resolved without
// evaluating it. The expected set is pinned: a new expression row must be
// reviewed and added here rather than escaping validation. Entries are full row
// labels (preset plus nested group path), so nested rows cannot collide with a
// same-id row elsewhere.
const loaderExpressionRows = new Set(['lean-cordis/skill-filesystem', 'lean-cordis-ptc/skill-filesystem'])

function hasLoaderExpression(value) {
  if (Array.isArray(value)) return value.some(hasLoaderExpression)
  if (value === null || typeof value !== 'object') return false
  return Object.entries(value).some(([key, inner]) => key === '__jsExpr' || hasLoaderExpression(inner))
}

function rowsWithConfig(rows, label, collected = []) {
  for (const row of rows) {
    if (row.group === true) rowsWithConfig(row.config, `${label}/${row.id}`, collected)
    else if (row.config !== undefined) collected.push({ row, label: `${label}/${row.id}` })
  }
  return collected
}

// `Schema.resolve(..., strict = true)` drops undeclared keys instead of
// throwing, so the resolved value must be compared with the source: objects by
// key, arrays by index. Every returned path names a key that vanished during
// resolution, i.e. a config field the upstream schema does not declare.
function droppedPaths(source, resolved, path = '') {
  if (Array.isArray(source)) {
    if (!Array.isArray(resolved)) return [path || '<root>']
    return source.flatMap((item, index) => droppedPaths(item, resolved[index], `${path}[${index}]`))
  }
  if (source === null || typeof source !== 'object') return []
  if (resolved === null || typeof resolved !== 'object') return [path || '<root>']
  const prefix = path === '' ? '' : `${path}.`
  const keys = Object.keys(source)
  const dropped = keys.filter(key => !Object.hasOwn(resolved, key)).map(key => `${prefix}${key}`)
  const nested = keys
    .filter(key => Object.hasOwn(resolved, key))
    .flatMap(key => droppedPaths(source[key], resolved[key], `${prefix}${key}`))
  return [...dropped, ...nested]
}

// `Schema.resolve` forwards `strict` only to the top level: nested object
// properties are resolved without it, so an undeclared key inside a declared
// object is merged back instead of dropped and stays invisible to the
// source/resolved comparison above. `dict` is schemastery's internal map of
// declared keys; walk it to name undeclared nested keys as well.
const descendableSchemaTypes = new Set(['object', 'array'])

function undeclaredConfigPaths(value, schema, path = '') {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => {
      const itemPath = `${path}[${index}]`
      // Primitive elements are fully covered by the schema resolution above;
      // composite ones need the same declared-type check as object properties.
      if (item === null || typeof item !== 'object') return []
      if (schema?.inner === undefined || !descendableSchemaTypes.has(schema.inner.type)) {
        throw new Error(
          `${itemPath} holds a composite value but its schema type "${schema?.inner?.type ?? 'no inner schema'}" `
          + 'is not handled by this adapter; extend undeclaredConfigPaths before storing nested config under it',
        )
      }
      return undeclaredConfigPaths(item, schema.inner, itemPath)
    })
  }
  if (value === null || typeof value !== 'object' || schema?.dict === undefined) return []
  const prefix = path === '' ? '' : `${path}.`
  return Object.keys(value).flatMap((key) => {
    const keyPath = `${prefix}${key}`
    if (!Object.hasOwn(schema.dict, key)) return [keyPath]
    const declared = schema.dict[key]
    const child = value[key]
    // Primitive leaves are fully covered by the schema resolution above; only a
    // composite value needs a schema walk, and only if this adapter supports it.
    if (child === null || typeof child !== 'object') return []
    if (!descendableSchemaTypes.has(declared.type)) {
      throw new Error(
        `${keyPath} holds a composite value but its schema type "${declared.type}" is not handled by this adapter; `
        + 'extend undeclaredConfigPaths before storing nested config under it',
      )
    }
    return undeclaredConfigPaths(child, declared, keyPath)
  })
}

test('every mounted preset config row is accepted by its upstream schema', () => {
  // Two self-checks guard this test's premise, split by what they can cover:
  // - the per-schema probe below covers every known schema even when no row
  //   mounts it, but a required key can make the bare probe throw before it
  //   proves anything;
  // - the row-level sentinel reuses each real config, so it always resolves and
  //   proves the schema still drops an extra key for the row being validated.
  for (const [name, schema] of configSchemas) {
    assert.notEqual(schema.dict, undefined,
      `${name} Config no longer exposes schemastery's internal \`dict\`; the nested key check would silently stop working`)
    try {
      const [probe] = Schema.resolve({ __probeUndeclared: 1 }, schema, {}, true)
      assert.equal(Object.hasOwn(probe, '__probeUndeclared'), false,
        `${name} Config no longer restricts undeclared keys, so this validator cannot catch stale config`)
    } catch (error) {
      if (error?.name !== 'ValidationError') throw error
    }
  }

  // Direct evidence that the nested adapter itself rejects an undeclared key
  // inside a declared object: schema resolution keeps such keys (see above).
  assert.deepEqual(
    undeclaredConfigPaths({ agentOptions: { notAKey: 1 } }, toolSubagentConfig),
    ['agentOptions.notAKey'],
  )

  const skipped = new Set()
  for (const presetId of ['lean', 'lean-cordis', 'lean-ptc', 'lean-cordis-ptc']) {
    for (const { row, label } of rowsWithConfig(preset(presetId).config.plugins, presetId)) {
      const where = `${label} (${row.name})`
      const schema = configSchemas.get(row.name)
      if (hasLoaderExpression(row.config)) {
        skipped.add(label)
        // The expression value cannot be evaluated, but its key must still be
        // declared. `dict` is schemastery's internal map of declared keys; a
        // schema without it cannot be checked this way.
        assert.ok(schema?.dict !== undefined,
          `${where} carries a Loader expression but its Config exposes no \`dict\` to check key names; validate it another way`)
        const unknown = Object.keys(row.config).filter(key => !Object.hasOwn(schema.dict, key))
        assert.deepEqual(unknown, [],
          `${where} config has keys its upstream schema does not declare: ${unknown.join(', ')}`)
        continue
      }
      if (row.name === prunerName) {
        assert.doesNotThrow(() => resolvePrunerConfig(row.config), `${where} config is rejected by its resolver`)
        continue
      }
      assert.ok(schema !== undefined,
        `${where} carries config but this test has no upstream schema for it: newly added config rows need a validator`)
      const [sentinel] = Schema.resolve({ ...row.config, __probeUndeclared: 1 }, schema, {}, true)
      assert.equal(Object.hasOwn(sentinel, '__probeUndeclared'), false,
        `${where} Config accepts undeclared keys, so this row's validator cannot catch stale config`)
      const [resolved] = Schema.resolve(row.config, schema, {}, true)
      const undeclared = [...new Set([
        ...droppedPaths(row.config, resolved),
        ...undeclaredConfigPaths(row.config, schema),
      ])]
      assert.deepEqual(undeclared, [],
        `${where} config has keys its upstream schema does not declare: ${undeclared.join(', ')}`)
    }
  }
  assert.deepEqual([...skipped].sort(), [...loaderExpressionRows].sort(),
    'a preset row gained a Loader expression: decide explicitly whether it can be validated')
})
