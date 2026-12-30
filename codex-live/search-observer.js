import { randomUUID } from 'node:crypto'

const text = value => typeof value === 'string' && value.trim() ? value : undefined

function webUrl(value) {
  const url = text(value)
  if (url && /^https?:\/\//i.test(url) && URL.canParse(url)) return url
}

// Keep the returned result array intact, but never persist the enclosing response.
function details(action) {
  const fields = {}
  if (action?.type === 'open_page' || action?.type === 'find_in_page') {
    fields.action = action.type
    if (webUrl(action.url)) fields.url = action.url
    if (text(action.pattern)) fields.pattern = action.pattern
  } else if (action?.type === 'search') {
    fields.action = 'search'
    const queries = Array.isArray(action.queries) ? action.queries.filter(text) : []
    if (queries.length) fields.queries = queries
    else if (text(action.query)) fields.queries = [action.query]
  }
  if (Array.isArray(action?.sources)) {
    fields.sources = action.sources.filter(source => webUrl(source?.url)).map(({ url, title }) => (
      text(title) ? { url, title } : { url }
    ))
  }
  return fields
}

export function observeSearch(options, publish) {
  const calls = new Map()
  const completed = new Set()
  function update(id, status, fields = {}) {
    if (!text(id)) return
    const previous = calls.get(id)
    if (previous && previous.status !== 'running' && status === 'running') return
    const snapshot = {
      ...previous ?? { callId: `codex-${randomUUID()}`, action: 'search' },
      ...fields, status,
    }
    if (previous && JSON.stringify(previous) === JSON.stringify(snapshot)) return
    calls.set(id, snapshot)
    try {
      publish(snapshot)
    } catch {
      // A disconnected session must not turn a hosted search into a model error.
    }
  }

  function observe(event) {
    switch (event?.type) {
      case 'response.web_search_call.in_progress':
      case 'response.web_search_call.searching':
        return update(event.item_id, 'running')
      case 'response.web_search_call.completed':
        // Codex announces completion before output_item.done supplies the action.
        completed.add(event.item_id)
        return update(event.item_id, 'running')
      case 'response.web_search_call.failed':
        return update(event.item_id, 'failed')
      case 'response.output_item.added':
      case 'response.output_item.done': {
        const item = event.item
        if (item?.type !== 'web_search_call') return
        const status = item.status === 'failed' || item.status === 'incomplete' ? 'failed'
          : item.status === 'completed' || event.type === 'response.output_item.done' ? 'completed' : 'running'
        const fields = details(item.action)
        if (Array.isArray(item.results)) fields.results = item.results
        return update(item.id, status, fields)
      }
      case 'response.completed':
        if (Array.isArray(event.response?.output)) {
          for (const item of event.response.output) observe({ type: 'response.output_item.done', item })
        }
    }
  }

  return {
    options: {
      ...options,
      onProviderStreamEvent(event, model) {
        observe(event)
        return options?.onProviderStreamEvent?.(event, model)
      },
    },
    close(status) {
      for (const [id, call] of calls) {
        if (call.status === 'running') update(id, completed.has(id) ? 'completed' : status)
      }
    },
  }
}
