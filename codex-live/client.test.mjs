/**
 * Browser-half tests for the Codex quota page.
 *
 * `client.js` is a plain script that hands its factory to
 * `window.__ModuleLoader__`; the test installs that global, imports the file,
 * and calls the factory with fake platform modules. No browser, network, or
 * installed dependency is needed. The pure functions are reached through the
 * factory's `__test` field; the input slot is rendered with a small hook stub.
 *
 * Run: node --test
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'

const packageJson = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'))
const clientSource = await readFile(new URL('./client.js', import.meta.url), 'utf8')
const hostSource = await readFile(new URL('./index.js', import.meta.url), 'utf8')

/** Factory registration captured from the module-loader global. */
let registered

const previousWindow = globalThis.window
globalThis.window = {
  __ModuleLoader__: {
    load(manifest) { registered = manifest },
  },
}
try {
  await import('./client.js')
} finally {
  if (previousWindow === undefined) delete globalThis.window
  else globalThis.window = previousWindow
}

const buttons = new Map()
const inputs = new Map()

/** Render function components and collect text and clickable controls. */
const React = {
  createElement(type, props, ...children) {
    if (typeof type === 'function') return type(props)
    if (type === 'input') inputs.set(props.type, props)
    const text = type === 'style' ? '' : children.flat().join('')
    if (props?.onClick) buttons.set(props['aria-label'] ?? text, props.onClick)
    return text
  },
  Fragment: Symbol('Fragment'),
  useSyncExternalStore(_subscribe, snapshot) { return snapshot() },
  useState() {},
  useEffect() {},
  useMemo(factory) { return factory() },
  useCallback(callback) { return callback },
  useRef() { return { current: undefined } },
  useId() { return 'id' },
}

/** The two primitives the factory requires; both are placeholders here. */
const primitives = { Modal: () => null, Button: () => null }

/** The factory result, including the test-only `__test` surface. */
const factory = registered.factory((specifier) => {
  if (specifier === 'react') return React
  if (specifier === '@deepseek-ai/dsh-client-ui-primitives') return primitives
  throw new Error(`unexpected platform require: ${specifier}`)
})
const api = factory.__test

test('manifest declares the browser half and the settings-shell dependency', () => {
  assert.ok(packageJson.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-settings-general'))
  assert.deepEqual(packageJson.dsh.bundle, { patch: './cordis.patch.yml' })
  assert.equal(registered.id, '@ffff2004-dsh-packages/codex-live')
  assert.deepEqual(factory.inject, ['slots', 'locale'])
})

test('the browser routes agree with the Host path constants', () => {
  const hostQuota = hostSource.match(/export const QUOTA_PATH = ['"]([^'"]+)['"]/u)?.[1]
  const hostConsume = hostSource.match(/export const CONSUME_PATH = ['"]([^'"]+)['"]/u)?.[1]
  const clientQuota = clientSource.match(/const QUOTA_URL = ['"]([^'"]+)['"]/u)?.[1]
  const clientConsume = clientSource.match(/const CONSUME_URL = ['"]([^'"]+)['"]/u)?.[1]
  assert.ok(hostQuota !== undefined && clientQuota !== undefined)
  assert.ok(hostConsume !== undefined && clientConsume !== undefined)
  assert.equal(`/${clientQuota}`, hostQuota)
  assert.equal(`/${clientConsume}`, hostConsume)
})

test('windowLabel switches from rounded hours to rounded days at 48 hours', () => {
  assert.equal(api.windowLabel(18000), '5 小时')
  assert.equal(api.windowLabel(604800), '7 天')
  assert.equal(api.windowLabel(2592000), '30 天')
  assert.equal(api.windowLabel(90000), '25 小时')
  assert.equal(api.windowLabel(259200), '3 天')
  assert.equal(api.windowLabel(3600), '1 小时')
  assert.equal(api.windowLabel(1800), '1 小时')
  assert.equal(api.windowLabel(undefined), '窗口')
})

test('formatInstant keeps time-only on the same local day and names the date otherwise', () => {
  const now = new Date(2025, 10, 6, 12, 0).getTime()
  const sameDay = new Date(2025, 10, 6, 21, 27).getTime()
  const nextDay = new Date(2025, 10, 7, 9, 5).getTime()
  assert.equal(api.formatInstant(sameDay, now, api.tZh, 'zh'), '21:27')
  assert.equal(api.formatInstant(nextDay, now, api.tZh, 'zh'), '11 月 7 日 09:05')
  assert.equal(api.formatInstant(nextDay, now, api.tEn, 'en'), 'Nov 7, 09:05')
})

test('decorateCredits orders by expiry and picks the earliest credit plus the seven-day horizon', () => {
  const day = 24 * 60 * 60 * 1000
  const now = new Date(2025, 0, 10, 12, 0).getTime()
  const items = [
    { id: 'undated' },
    { id: 'later', expiresAt: now + 8 * day },
    { id: 'boundary', expiresAt: now + 7 * day },
    { id: 'tie-a', expiresAt: now + 2 * day },
    { id: 'tie-b', expiresAt: now + 2 * day },
  ]
  const before = items.map(item => item.id)
  const decorated = api.decorateCredits(items, now)
  assert.deepEqual(decorated.sorted.map(item => item.id), ['tie-a', 'tie-b', 'boundary', 'later', 'undated'])
  assert.equal(decorated.nearest.id, 'tie-a')
  assert.deepEqual(decorated.expiringSoonIds, ['tie-a', 'tie-b', 'boundary'])
  assert.deepEqual(items.map(item => item.id), before, 'the input order is preserved')

  const expired = api.decorateCredits([{ id: 'expired', expiresAt: now - 10 * day }], now)
  assert.equal(expired.nearest.id, 'expired')
  assert.deepEqual(expired.expiringSoonIds, ['expired'])

  const undated = api.decorateCredits([{ id: 'only' }], now)
  assert.equal(undated.nearest, undefined)
  assert.deepEqual(undated.expiringSoonIds, [])
})

test('builds the consume body from the credit the dialog opened with', () => {
  const credit = { id: 'credit-1', title: 'Full reset' }
  const body = api.consumePayload({ redeemRequestId: 'r1', credit })
  assert.deepEqual(body, { redeemRequestId: 'r1', creditId: 'credit-1' })
  assert.ok(Object.values(body).every(value => typeof value === 'string' && value.length > 0))
  assert.equal(api.consumePayload({ redeemRequestId: 'r2', credit: { id: 'credit-2' } }).creditId, 'credit-2')
})

test('remainingPercentOf rounds and clamps the remaining percentage', () => {
  assert.equal(api.remainingPercentOf({ remainingPercent: 94.6 }), 95)
  assert.equal(api.remainingPercentOf({ remainingPercent: 5.4 }), 5)
  assert.equal(api.remainingPercentOf({ remainingPercent: 5.5 }), 6)
  assert.equal(api.remainingPercentOf({ remainingPercent: -2 }), 0)
  assert.equal(api.remainingPercentOf({ remainingPercent: 140 }), 100)
  assert.equal(api.remainingPercentOf({}), 100)
  assert.equal(100 - api.remainingPercentOf({ remainingPercent: 89.6 }), 10)
})

test('remaining quota uses inclusive warning and danger thresholds', () => {
  for (const percent of [0, 15]) assert.equal(api.remainingColor(percent), 'var(--dsw-alias-state-error-primary)')
  for (const percent of [16, 30]) assert.equal(api.remainingColor(percent), 'var(--dsw-alias-state-warn-primary)')
  assert.equal(api.remainingColor(31), undefined)
})

test('outcomeText covers every outcome with non-empty copy', () => {
  assert.equal(api.outcomeText('reset', 2), '已重置 2 个窗口')
  assert.equal(api.outcomeText('reset'), '已重置')
  assert.equal(api.outcomeText('nothing-to-reset'), '当前没有需要重置的用量，券未消耗')
  assert.equal(api.outcomeText('no-credit'), '没有可用重置券')
  assert.equal(api.outcomeText('already-redeemed'), '这张券已生效或已被使用')
  const fake = (key, params) => `${key}${params === undefined ? '' : JSON.stringify(params)}`
  for (const outcome of ['reset', 'nothing-to-reset', 'no-credit', 'already-redeemed']) {
    assert.ok(api.outcomeText(outcome, undefined, fake).length > 0)
  }
})

test('the Chinese and English dictionaries have identical key sets', () => {
  assert.deepEqual(Object.keys(api.zh).sort(), Object.keys(api.en).sort())
})

function apply(services, translate = key => key) {
  const slots = new Map()
  let dictionaries
  const ctx = {
    get(key) { return services?.[key] },
    inject(keys, callback) { if (keys.every(key => services?.[key])) callback({ ...ctx, ...services }) },
    effect(factory) { return factory() },
    locale: {
      register(ns, dicts) { dictionaries = { ns, dicts }; return () => {} },
      bind() { return translate },
      getSnapshot() { return { active: 'zh' } },
    },
    slots: {
      inject(_key, callback) { callback() },
      register(options, component) { slots.set(options.name, { options, component }); return () => {} },
    },
  }
  factory.apply(ctx)
  return { slots, dictionaries }
}

function searchCards() {
  let definition
  apply({ uiConversation: { events: { register(value) { definition = value } } } }, key => api.zh[key])
  const contexts = new Map()
  let seq = 0
  return (data, location = { kind: 'unresolved' }) => {
    const type = 'plugin:codex-live/search'
    const event = { type, ignorable: true, seq: ++seq, time: seq * 100, data: { turn: 1, step: 2, ...data } }
    const claim = definition.match[type](event)
    if (!claim) return null
    const { id, role } = claim
    const match = { event, location }
    let context = contexts.get(id)
    if (!context) {
      assert.equal(role, 'start')
      context = { key: `${definition.kind}:${id}`, id, start: match, state: definition.start({}, match) }
      contexts.set(id, context)
    } else context.state = definition.update(context, match)
    return definition.buildViewNode(context)
  }
}

test('search snapshots update one native chat card with queries and sources, anchored at first sight', () => {
  const render = searchCards()
  const call = { callId: 'a', action: 'search', status: 'running' }
  const first = render(call)
  assert.equal(first.kind, 'tool-call')
  assert.equal(first.target, 'chat')
  assert.equal(first.data.root.phase, 'start')
  const other = render({ ...call, callId: 'b' })
  assert.notEqual(first.key, other.key)
  const queries = ['news', 'weather']
  const sources = [{ title: 'Forecast', url: 'https://example.org' }, { url: 'https://example.com' }]
  const finished = render({ ...call, status: 'completed', queries, sources })
  assert.equal(finished.key, first.key)
  assert.equal(finished.anchorSeq, first.anchorSeq)
  const { root } = finished.data
  assert.equal(root.kind, 'tool-result')
  assert.equal(root.name, 'Codex 搜索')
  assert.equal(root.isError, false)
  assert.equal(root.callTime, first.data.root.time)
  assert.deepEqual(JSON.parse(root.call.argsRaw), { queries })
  assert.equal(root.args.text('description'), 'news · weather')
  assert.equal(root.content[0].text, 'Forecast — https://example.org\nhttps://example.com')
})

test('standalone snapshots preserve page actions and distinguish failure from interruption', () => {
  const render = searchCards()
  const url = 'https://example.org'
  const failed = render({ callId: 'a', url, action: 'open_page', status: 'failed' }).data.root
  assert.equal(failed.name, 'Codex 打开网页')
  assert.equal(failed.isError, true)
  assert.equal(failed.args.text('description'), url)
  const stopped = render({ callId: 'b', url, action: 'find_in_page', pattern: 'abc', status: 'cancelled' }).data.root
  assert.equal(stopped.name, 'Codex 页内查找')
  assert.equal(stopped.error.code, 'interrupted')
  assert.deepEqual(JSON.parse(stopped.call.argsRaw), { url, pattern: 'abc' })
  const closed = { kind: 'step', step: { status: 'closed', end: { seq: 5, time: 500 } } }
  const stale = render({ callId: 'c', action: 'search', status: 'running' }, closed).data.root
  assert.equal(stale.error.code, 'interrupted')
})

test('native cards show ordered result text without altering raw snippets', () => {
  const render = searchCards()
  const text = 'Published: 2026-12-01; Crawled: today\n' + '正文'.repeat(12000)
  const snippet = '\uE200cite\uE202turn0search0\uE201 [wordlim: 200] ' + text
  const item = { title: 'Title', url: 'https://example.org', snippet }
  for (const action of ['search', 'open_page', 'find_in_page']) {
    const call = { action, callId: action, status: 'completed', results: [item, { snippet: 'Next' }, item] }
    const output = render(call).data.root.content[0].text
    const expected = [item.title, item.url, text].join('\n')
    assert.equal(output, [expected, 'Next', expected].join('\n\n'))
    assert.equal(item.snippet, snippet)
  }
  assert.deepEqual(render({ action: 'search', callId: 'empty', status: 'completed', results: [] }).data.root.content, [])
})

test('incompatible search records do not break conversation replay', () => {
  const render = searchCards()
  const call = { callId: 'a', action: 'search', status: 'completed' }
  assert.equal(render({ ...call, sources: [null] }), null)
  assert.equal(render({ ...call, queries: 'old' }), null)
})

test('apply registers the codex-quota section and both dictionaries', () => {
  const { slots, dictionaries } = apply()
  const registration = slots.get('settings.section')
  assert.equal(dictionaries.ns, 'codexQuota')
  assert.deepEqual(Object.keys(dictionaries.dicts).sort(), ['en', 'zh'])
  assert.equal(registration.options.name, 'settings.section')
  assert.equal(registration.options.id, 'codex-quota')
  assert.equal(registration.options.order, -5)
  assert.equal(registration.options.locale, 'codexQuota')
  assert.equal(registration.options.label(), 'nav')
  assert.equal(typeof registration.component, 'function')
})

function renderer(t, component) {
  // Drive renders explicitly, retaining state and running effects when dependencies change.
  const hooks = []
  let cursor
  t.mock.method(React, 'useState', initial => {
    const i = cursor++
    return [hooks[i] ?? initial, value => { hooks[i] = value }]
  })
  t.mock.method(React, 'useEffect', (effect, deps) => {
    const i = cursor++
    if (hooks[i] && deps.every((dep, j) => dep === hooks[i].deps[j])) return
    hooks[i]?.cleanup?.()
    hooks[i] = { deps, cleanup: effect() }
  })
  t.after(() => hooks.forEach(hook => hook?.cleanup?.()))
  return props => {
    cursor = 0
    buttons.clear()
    inputs.clear()
    return component(props)
  }
}

test('the input bar follows the configured provider and reloads quota on demand and after completed turns', async t => {
  const quota = 'api/codex-live/quota'
  const route = 'custom-codex'
  const reads = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.startsWith(`${quota}/guard?`)) return Response.json({ blocked: false, ticket: null })
    reads.push(`${options?.method ?? 'GET'} ${url}`)
    if (url === `${quota}?routeOnly=1`) return Response.json({ route })
    return Response.json({ status: 'ok', windows: [{ limitSeconds: 18000, remainingPercent: 73 }] })
  })

  let provider = 'codex-live'
  let notify, change, opened
  const eventSource = {
    subscribe(listener) { notify = listener },
    getSnapshot: () => ({ change }),
  }
  const store = { getSnapshot: () => ({ current: { provider } }) }
  const { slots } = apply({
    sessions: { binding: () => ({ eventSource }) },
    modelDirectories: { directoryFor: () => ({ store }) },
    settingsNavigation: { open(target) { opened = target } },
  })
  const { options, component } = slots.get('conversation.input.right')
  const props = options.inject('session')

  const draw = renderer(t, component)
  const render = () => draw(props)
  assert.equal(render(), null)
  await tick()
  assert.equal(render(), null)
  assert.deepEqual(reads, [`GET ${quota}?routeOnly=1`])

  provider = route
  render()
  await tick()
  assert.equal(render(), '5h 73%')
  assert.equal(reads.at(-1), `GET ${quota}`)
  buttons.get('5h 73%')()
  assert.deepEqual(opened, { section: 'codex-quota' })
  buttons.get('refresh')()
  await tick()
  assert.equal(reads.at(-1), `GET ${quota}?refresh=1`)

  function end(kind) {
    const event = { type: 'turn/end', data: { reason: { kind } } }
    change = { kind: 'append', entries: [{ event }] }
    notify()
  }
  end('cancelled')
  assert.equal(reads.length, 3)
  end('completed')
  await tick()
  assert.equal(reads.length, 4)
  assert.equal(reads.at(-1), `GET ${quota}`)
})

test('names the Host-reported credential path, falling back to the default home', () => {
  assert.equal(api.authPathOf({ status: 'no-credential' }), '~/.codex/auth.json')
  assert.equal(api.authPathOf({ status: 'no-credential', authPath: '' }), '~/.codex/auth.json')
  assert.equal(api.authPathOf({ status: 'token-expired', authPath: '/srv/codex/auth.json' }), '/srv/codex/auth.json')
  assert.equal(api.authPathOf(undefined), '~/.codex/auth.json')
})

test('a non-Codex parent can release a blocked child only with the current session ticket', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const guard = 'api/codex-live/quota/guard'
  let ticket = null
  const posts = []
  const polls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === guard && options.method === 'POST') {
      posts.push(JSON.parse(options.body))
      if (posts.at(-1).ticket === ticket) ticket = null
    } else if (url.startsWith(`${guard}?`)) {
      polls.push(url)
    } else if (url.endsWith('?routeOnly=1')) return Response.json({ route: 'codex-live' })
    else return Response.json({ status: 'ok', windows: [{ limitSeconds: 18000, remainingPercent: 5 }] })
    return Response.json({ blocked: ticket !== null, ticket })
  })
  const store = { getSnapshot: () => ({ current: { provider: 'another' } }) }
  const { slots } = apply({ sessions: { binding: () => undefined }, modelDirectories: { directoryFor: () => ({ store }) } }, api.tZh)
  const { component, options } = slots.get('conversation.input.right')
  const render = renderer(t, component)
  const parent = options.inject('parent/1')
  render(parent)
  await tick()
  assert.equal(render(parent), null)
  ticket = 'turn-1'
  t.mock.timers.tick(2000)
  await tick()
  assert.equal(polls.at(-1), `${guard}?sessionId=parent%2F1`)
  render(parent)
  await tick()
  assert.equal(render(parent), '▷5h 5%')
  const label = '额度不足，放行本轮及子会话请求'
  // A new turn started since the last poll. The stale click must not approve it.
  ticket = 'turn-2'
  await buttons.get(label)()
  assert.deepEqual(posts, [{ sessionId: 'parent/1', ticket: 'turn-1' }])
  assert.match(render(parent), /▷/u)
  await buttons.get(label)()
  assert.deepEqual(posts.at(-1), { sessionId: 'parent/1', ticket: 'turn-2' })
  assert.equal(render(parent), null)
  ticket = 'turn-3'
  t.mock.timers.tick(2000)
  await tick()
  assert.match(render(parent), /▷/u)
  assert.equal(render(options.inject('sibling')), null)
  await tick()
  const count = polls.length
  t.mock.timers.tick(2000)
  assert.deepEqual(polls.slice(count), [`${guard}?sessionId=sibling`])
})

test('plugin settings save a numeric quota threshold including zero and reject invalid percentages', async t => {
  const writes = []
  const form = {
    getSnapshot: () => ({ status: 'ready', revision: 4, writable: true, value: { webSearch: 'disabled', quotaThreshold: 10 } }),
    mutate(ops, revision) { writes.push({ ops, revision }); return true },
  }
  const { slots } = apply({ configForms: { get: () => form, whileServed: (_, callback) => callback() } })
  const { component, options } = slots.get('plugins.bundle.config')
  renderer(t, component)({ ...options.inject(), t: key => key })
  const input = inputs.get('number')
  assert.equal(input.defaultValue, 10)
  for (const valueAsNumber of [NaN, -1, 101, 1.5, 0]) await input.onBlur({ currentTarget: { valueAsNumber } })
  assert.deepEqual(writes, [{ ops: [{ op: 'set', path: ['quotaThreshold'], value: 0 }], revision: 4 }])
})
