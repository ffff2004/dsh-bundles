import { randomUUID } from 'node:crypto'

export function createTurns(ctx, onChange) {
  // Creation edges survive individual turns and subagent residency epochs.
  const parents = new Map()
  const active = new Set()
  const waiting = new Map()
  const tickets = new Map()
  const grants = new Set()

  function lineage(id) {
    const seen = new Set()
    while (id && !seen.has(id)) {
      seen.add(id)
      id = parents.get(id)
    }
    return seen
  }

  function invalidate(id) {
    for (const ancestor of lineage(id)) tickets.delete(ancestor)
  }

  function allowed(id) {
    for (const ancestor of lineage(id)) if (grants.has(ancestor)) return true
    return false
  }

  function rememberParent(id, parent) {
    if (!parent || parents.get(id) === parent) return
    const wasAllowed = allowed(id)
    const blocked = blockedWithin(id)
    for (const child of blocked) invalidate(child)
    parents.set(id, parent)
    if (blocked.length) invalidate(id)
    if (allowed(id) !== wasAllowed) onChange()
  }

  function finish(id) {
    active.delete(id)
    if (waiting.delete(id)) invalidate(id)
    else tickets.delete(id)
    if (grants.delete(id)) onChange()
  }

  ctx.on('subagent/start', ({ id, parentSessionId }) => rememberParent(id, parentSessionId), { global: true })
  ctx.on('session/event', ({ id, header }, event) => {
    if (event.type === 'turn/start') {
      finish(id)
      if (header?.origin === 'subagent') rememberParent(id, header.parentSession)
      active.add(id)
    } else if (event.type === 'turn/end') finish(id)
  }, { global: true })
  ctx.on('session/disposed', session => finish(session.id), { global: true })

  function block(id) {
    let entry = waiting.get(id)
    if (!entry) {
      entry = { count: 0 }
      waiting.set(id, entry)
      invalidate(id)
    }
    entry.count++
    let done = false
    return () => {
      if (done || waiting.get(id) !== entry) return
      done = true
      if (--entry.count) return
      waiting.delete(id)
      invalidate(id)
      // Without an observed turn/start, never carry a grant past this request group.
      if (!active.has(id)) grants.delete(id)
    }
  }

  function blockedWithin(id) {
    return [...waiting.keys()].filter(child => !allowed(child) && lineage(child).has(id))
  }

  function status(id) {
    if (!blockedWithin(id).length) return { blocked: false, ticket: null }
    if (!tickets.has(id)) tickets.set(id, randomUUID())
    return { blocked: true, ticket: tickets.get(id) }
  }

  function release(id, ticket) {
    if (!ticket || ticket !== tickets.get(id)) return
    const blocked = blockedWithin(id)
    if (!blocked.length) return
    for (const target of active.has(id) ? [id] : blocked) grants.add(target)
    for (const child of blocked) invalidate(child)
    onChange()
  }

  function clearGrants() {
    tickets.clear()
    if (!grants.size) return
    grants.clear()
    onChange()
  }

  return { allowed, block, status, release, clearGrants }
}
