import assert from 'node:assert/strict'
import { setImmediate as flush } from 'node:timers/promises'
import test from 'node:test'
import { createGuard } from './guard.js'
import { createQuotaService } from './quota.js'

function setup(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_700_000_000_000 })
  const state = { accountId: 'one', threshold: 10, reads: 0, windows: [[9, 30]] }
  const blocked = new Set()
  const grants = new Set()
  const quota = createQuotaService({
    baseUrl: 'https://example.test', now: () => Date.now(),
    readAuth: async () => ({ accountId: state.accountId, token: 'test' }),
    fetchJson: async () => {
      state.reads++
      if (state.failure) return { status: 503 }
      if (state.delay) await state.delay
      const [primary_window, secondary_window] = state.windows.map(([left, after]) => ({
        used_percent: 100 - left, reset_after_seconds: after,
      }))
      return { status: 200, body: { rate_limit: { primary_window, secondary_window } } }
    },
  })
  const guard = createGuard({
    quota, threshold: () => state.threshold,
    turns: {
      allowed: id => grants.has(id),
      clearGrants: () => grants.clear(),
      block(id) {
        blocked.add(id)
        return () => blocked.delete(id)
      },
    },
  })
  t.after(guard.dispose)
  return { guard, state, blocked, grants, refresh: () => quota.snapshot({ refresh: true }) }
}

test('strict threshold; a secondary window blocks through the latest reset, bypassing the TTL', async t => {
  const { state, guard, blocked } = setup(t)
  state.windows = [[10]]
  await guard.wait('a')
  t.mock.timers.tick(60_000)
  state.windows = [[9, 5], [0, 20]]
  const request = guard.wait('a')
  await flush()
  assert.ok(blocked.has('a'))
  t.mock.timers.tick(19_999)
  await flush()
  assert.equal(state.reads, 2)
  state.windows = [[10]]
  t.mock.timers.tick(1)
  await request
  assert.equal(state.reads, 3)
  assert.equal(blocked.size, 0)
})

test('unknown usage fails open, but failures and stale resets after a low reading retry at 60s', async t => {
  const { state, guard, blocked } = setup(t)
  state.failure = true
  await guard.wait('a')
  state.failure = false
  state.windows = [[0]]
  const request = guard.wait('a')
  await flush()
  state.failure = true
  t.mock.timers.tick(60_000)
  await flush()
  assert.equal(state.reads, 3)
  state.failure = false
  state.windows = [[1, -5]]
  t.mock.timers.tick(60_000)
  await flush()
  t.mock.timers.tick(59_999)
  await flush()
  assert.equal(state.reads, 4)
  assert.equal(blocked.size, 1)
  state.windows = [[100]]
  t.mock.timers.tick(1)
  await request
})

test('a manual refresh wakes all, a grant wakes only its session, switching accounts revokes it', async t => {
  const { state, guard, blocked, grants, refresh } = setup(t)
  const first = guard.wait('a')
  const second = guard.wait('b')
  await flush()
  assert.equal(state.reads, 1)
  grants.add('a')
  guard.wake()
  await first
  await guard.wait('a')
  assert.deepEqual([...blocked], ['b'])
  state.accountId = 'two'
  await guard.checkAccount()
  const third = guard.wait('a')
  await flush()
  assert.equal(blocked.size, 2)
  state.windows = [[99]]
  await refresh()
  await Promise.all([second, third])
  assert.equal(blocked.size, 0)
})

test('a reset passed since the last page read forces a new check even within the TTL', async t => {
  const { state, guard, refresh } = setup(t)
  await refresh()
  t.mock.timers.tick(31_000)
  state.windows = [[100]]
  const request = guard.wait('a')
  await flush()
  t.mock.timers.tick(1)
  await request
  assert.equal(state.reads, 2)
})

test('switching accounts while blocked rechecks usage and releases only after confirmation', async t => {
  const { state, guard, blocked } = setup(t)
  const request = guard.wait('a')
  await flush()
  state.accountId = 'another'
  state.windows = [[100]]
  const gate = Promise.withResolvers()
  state.delay = gate.promise
  const check = guard.checkAccount()
  await flush()
  guard.wake()
  assert.equal(blocked.size, 1)
  gate.resolve()
  await check
  await request
  assert.equal(blocked.size, 0)
})

test('lowering threshold releases immediately; zero avoids usage entirely', async t => {
  const { state, guard } = setup(t)
  const request = guard.wait('a')
  await flush()
  state.threshold = 9
  guard.wake()
  await request
  state.threshold = 0
  t.mock.timers.tick(120_000)
  await guard.wait('b')
  assert.equal(state.reads, 1)
})

test('cancellation interrupts an initial read or a blocked turn without cancelling other requests', async t => {
  const { state, guard, blocked } = setup(t)
  const gate = Promise.withResolvers()
  state.delay = gate.promise
  const a = new AbortController()
  const b = new AbortController()
  const first = guard.wait('a', a.signal)
  const second = guard.wait('b', b.signal)
  await flush()
  a.abort()
  await assert.rejects(first, { name: 'AbortError' })
  gate.resolve()
  await flush()
  assert.deepEqual([...blocked], ['b'])
  b.abort()
  await assert.rejects(second, { name: 'AbortError' })
  t.mock.timers.tick(60_000)
  await flush()
  assert.equal(state.reads, 1)
  assert.equal(blocked.size, 0)
})
