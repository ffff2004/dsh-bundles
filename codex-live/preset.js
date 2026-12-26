import { assertOwner } from './owner.js'
import { instructions, preferences, project } from './instructions.js'
import { registerSkills } from './skills.js'

export const inject = ['codexLive', 'systemPrompt', 'tools', 'skills', 'fs', 'workingDirectory', 'agents']

function options(selection, entry, config, sdk) {
  const preferred = !config.model || config.model === selection.model
  const candidate = preferred && config.model_reasoning_effort
  const effort = entry.supported_reasoning_levels?.some(level => level.effort === candidate)
    ? candidate : entry.default_reasoning_level
  const verbosity = (preferred && config.model_verbosity) || entry.default_verbosity
  return {
    model: selection.model,
    effort: selection.reasoningEffort === undefined ? effort : undefined,
    verbosity: entry.support_verbosity === false ? undefined : verbosity,
    search: !entry.web_search_tool_type || config.web_search === 'disabled' || /\bweb_search\b/.test(sdk)
      ? false : config.web_search ?? 'cached',
  }
}

export function apply(ctx) {
  const live = ctx.codexLive
  const { config, global } = preferences(live.codexHome)
  registerSkills(ctx, live.codexHome, config)
  ctx.inject(['codexApps'], inner => { inner.codexApps.register(inner) })
  const states = new WeakMap()
  ctx.systemPrompt.section({ name: 'codex:instructions', order: 0, complete: true, text: '{{codex_instructions}}' })
  ctx.systemPrompt.context({ name: 'codex:workspace', order: 0, required: true, text: '{{codex_workspace}}' })
  ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const { agent, modelSelection: selection, signal } = context
    const result = await next()
    const variables = { ...result.variables, codex_instructions: '', codex_workspace: '' }
    if (!agent || !selection) return { ...result, variables }
    const session = agent.session
    await assertOwner(session, ctx.agents)
    if (selection.provider !== live.route) throw new Error('Codex mode requires provider ' + live.route)
    if (ctx.workingDirectory.host(session)) throw new Error('Codex mode requires a local execution host')
    const parts = ['tools:ptc-only', 'tools:sdk'].map(name => {
      const text = result.sections.find(section => section.name === name)?.text
      if (!text?.trim()) throw new Error('Codex mode requires ' + name)
      return text
    })
    let state = states.get(session)
    if (!state) {
      state = {}
      states.set(session, state)
      ctx.effect(() => () => state.unbind?.(), 'codex mode')
    }
    if (state.entry?.slug !== selection.model) {
      await live.ready
      const entry = live.entry(selection.model)
      if (!entry) throw new Error('Model missing from Codex cache: ' + selection.model)
      state.prompt = instructions(entry, config, message => ctx.logger.warn(message))
      state.entry = entry
    }
    const cwd = await ctx.workingDirectory.ensure(agent, signal)
    if (state.cwd !== cwd) {
      state.project = await project(ctx.fs, cwd, config, signal)
      state.cwd = cwd
    }
    state.unbind?.()
    state.unbind = live.bind(String(session.id), options(selection, state.entry, config, parts[1]))
    variables.codex_workspace = ['Working directory: ' + cwd, global, state.project].filter(Boolean).join('\n\n')
    variables.codex_instructions = [state.prompt, ...parts].join('\n\n')
    return { ...result, variables }
  })
}
