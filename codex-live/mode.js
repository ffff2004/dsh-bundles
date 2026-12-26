// Only active Codex preset sessions get wire overrides. Guard cleanup against
// old scopes being disposed after a replacement has already been mounted.
export function createModes() {
  const modes = new Map()
  return {
    bind(id, mode) {
      modes.set(id, mode)
      return () => { if (modes.get(id) === mode) modes.delete(id) }
    },
    options(model, options) {
      const mode = modes.get(options?.sessionId)
      if (!mode || model.id !== mode.model) return options
      return {
        ...options,
        async onPayload(body, route) {
          const payload = await options.onPayload?.(body, route) ?? body
          if (mode.verbosity) payload.text = { ...payload.text, verbosity: mode.verbosity }
          if (mode.effort) payload.reasoning = { ...payload.reasoning, effort: mode.effort }
          if (mode.search && !payload.tools?.some(t => t.type === 'web_search')) {
            payload.tools = [...payload.tools ?? [], { type: 'web_search', external_web_access: mode.search === 'live' }]
          }
          return payload
        },
      }
    },
  }
}
