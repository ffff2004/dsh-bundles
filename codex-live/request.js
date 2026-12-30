/**
 * Omit session-level cache grouping: GPT-5.6+ routes caches automatically, and
 * this deployment needs no separate cache accounting. Avoiding unnecessary
 * grouping may help cross-session reuse; it does not guarantee more cache hits.
 * Preserve transport/session identity and retention. OpenAI API guidance is not
 * a guarantee of identical behavior on the ChatGPT backend used by this route.
 * https://developers.openai.com/api/docs/guides/prompt-caching.md#prompt-cache-keys
 */
export function requestOptions(options, search = 'disabled') {
  return {
    ...options,
    onPayload: async (body, model) => {
      const replacement = await options?.onPayload?.(body, model)
      const payload = replacement === undefined ? body : replacement
      delete payload.prompt_cache_key
      if (search !== 'disabled' && !payload.tools?.some(tool => tool.type === 'web_search')) {
        payload.tools = [...payload.tools ?? [], { type: 'web_search', external_web_access: search === 'live' }]
      }
      if (search !== 'disabled' && !payload.include?.includes('web_search_call.results')) {
        payload.include = [...payload.include ?? [], 'web_search_call.results']
      }
      return payload
    },
  }
}
