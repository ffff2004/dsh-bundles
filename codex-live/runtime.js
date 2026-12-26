import { assertOwner } from './owner.js'
import { preferences } from './instructions.js'

export const inject = ['codexLive', 'systemPrompt', 'workingDirectory', 'agents']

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
  const states = new WeakMap()
  async function resolve(session, model) {
    let state = states.get(session)
    if (!state) {
      state = {}
      states.set(session, state)
      ctx.effect(() => () => state.unbind?.(), 'codex mode')
    }
    if (state.entry?.slug !== model) {
      await live.ready
      const entry = live.entry(model)
      if (!entry) throw new Error('Model missing from Codex cache: ' + model)
      state.entry = entry
    }
    return state
  }
  ctx.provide('codexMode', {
    config, global, codexHome: live.codexHome,
    async entry(session, model) { return (await resolve(session, model)).entry },
  })
  ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const { agent, modelSelection: selection } = context
    if (!agent || !selection) return next()
    const session = agent.session
    await assertOwner(session, ctx.agents)
    if (selection.provider !== live.route) throw new Error('Codex mode requires provider ' + live.route)
    if (ctx.workingDirectory.host(session)) throw new Error('Codex mode requires a local execution host')
    const state = await resolve(session, selection.model)
    const result = await next()
    const sdk = result.sections.find(section => section.name === 'tools:sdk')?.text ?? ''
    state.unbind?.()
    state.unbind = live.bind(String(session.id), options(selection, state.entry, config, sdk))
    return result
  })
}
