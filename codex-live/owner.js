// DSH persists a principal on non-owner user/retry messages. Reject mixed
// histories too: steering, retry and resume must not inherit owner privileges.
const checked = new WeakMap()
export async function assertOwner(session, agents, seen = new Set()) {
  if (!session?.readEvents || seen.has(session)) throw new Error('Codex requires an owner session')
  seen.add(session)
  if (session.header?.origin === 'subagent') {
    await assertOwner(agents?.get(session.header.parentSession)?.session, agents, seen)
  }
  const offset = checked.get(session) ?? 0
  const events = await session.readEvents(offset)
  for (const event of events) {
    if (event.type !== 'agent/inbox/spliced') continue
    for (const message of event.data.inserted) {
      const principal = message.source?.principal
      if (principal && principal.kind !== 'owner') throw new Error('Codex requires an owner session')
    }
  }
  checked.set(session, offset + events.length)
}
