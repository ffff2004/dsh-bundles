import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import React from 'react'
import renderer from 'react-test-renderer'

const source = await readFile(new URL('./client.js', import.meta.url), 'utf8')
const h = React.createElement
const { act } = renderer
const success = { status: 204 }
const workspace = { workspaceId: 'project', sessionIds: ['a', 'b'], path: '/projects/a #+& 一' }
const second = { workspaceId: 'other', sessionIds: ['c'], path: '/other' }

async function setup(t, { supported = true, responses = [] } = {}) {
  const calls = [], frames = [], components = {}, cleanups = []
  let plugin, definition, copy, ui, confirmed = false, dismissals = 0
  class Container {
    constructor(props) { this.hidden = Boolean(props.hidden) }
    append(frame) { frame.parentNode = this; frame.loads++ }
    moveBefore(frame) { frame.parentNode = this }
  }
  if (!supported) delete Container.prototype.moveBefore
  const document = {
    createElement(tag) {
      assert.equal(tag, 'iframe')
      const frame = {
        style: {}, loads: 0,
        set src(value) { this.url = value; if (this.parentNode) this.loads++ },
        get src() { return this.url },
        remove() { this.parentNode = null },
      }
      frames.push(frame)
      return frame
    },
  }
  const modules = { react: React, '@deepseek-ai/dsh-client-ui-primitives': { Button: 'button', MenuItemButton: 'menuitem' } }
  runInNewContext(source, {
    window: { confirm: () => confirmed, __ModuleLoader__: { load({ factory }) { plugin = factory(name => modules[name]) } } },
    AbortController, Element: Container, document,
    fetch: async (url, options) => { calls.push({ url, ...options }); return responses.shift() ?? success },
  })
  plugin.apply({
    effect(fn) { const cleanup = fn(); if (cleanup) cleanups.push(cleanup) },
    locale: { register(_, messages) { copy = messages } },
    sidebarRightTabs: { register(type) { definition = type } },
    slots: {
      inject(_, register) { register() },
      register({ name }, component) { components[name] = component },
    },
  })
  const Body = components['sidebar.right.pane.tab']
  const menu = components['sidebar.right.tab.menu.item']
  const parking = components['shell.overlay']
  const signals = new Map()
  async function render(sessions, { items = [workspace, second], phase = 'ready', language = 'en', kind = 'code-server' } = {}) {
    const shared = { useWorkspaces: select => select({ items, phase }), t: key => copy[language][key] }
    const view = h(React.Fragment, null, h(parking, shared), sessions.map(([key, sessionId, visible = true]) => {
      if (!signals.has(key)) signals.set(key, new AbortController().signal)
      const tab = { id: key, visible, signal: signals.get(key) }
      return h(Body, { ...shared, key, sessionId, useTabInfo: () => ({ tab }) })
    }), h(menu, { ...shared, tab: { kind }, sessionId: sessions[0]?.[1], dismiss() { dismissals++ } }))
    await act(async () => {
      if (ui) ui.update(view)
      else ui = renderer.create(view, { createNodeMock: ({ props }) => new Container(props) })
    })
  }
  t.after(() => act(() => { ui?.unmount(); for (const cleanup of cleanups.reverse()) cleanup() }))
  const body = index => ui.root.findAllByType(Body)[index]
  const buttons = index => body(index).findAllByType('button').map(button => button.props.children)
  async function click(label, index = 0) {
    const button = body(index).findByProps({ children: label })
    await act(async () => { button.props.onClick() })
  }
  async function select(label, confirm = false) {
    confirmed = confirm
    const item = ui.root.findByProps({ children: label })
    assert.equal(item.type, 'menuitem')
    assert.ok(!item.props.disabled)
    const previous = dismissals
    await act(async () => { item.props.onSelect() })
    assert.equal(dismissals, previous + 1)
  }
  return { render, buttons, click, select, definition, calls, frames,
    text: () => JSON.stringify(ui.toJSON()), menuItems: () => ui.root.findAllByType('menuitem') }
}

test('Code opens on first display; hiding, switching sessions, closing and changing path preserve the workspace IDE', async t => {
  const { render, definition, calls, frames } = await setup(t)
  assert.equal(definition.kind, 'code-server')
  assert.equal(definition.guide[0].title(), 'Code')
  await render([['first', 'a', false]])
  assert.equal(calls.length, 0)
  await render([['first', 'a']])
  assert.equal(calls[0].url, 'code-server/_dsh/start')
  assert.equal(calls[0].cache, 'no-store')
  const [frame] = frames
  assert.equal(frame.src, `code-server/?folder=${encodeURIComponent(workspace.path)}`)
  await render([['first', 'a', false]])
  assert.equal(frame.parentNode.hidden, true)
  await render([['first', 'a', false], ['second', 'b']])
  assert.equal(frame.parentNode.hidden, false)
  await render([])
  assert.equal(frame.parentNode.hidden, true)
  await render([['new', 'a']], { items: [{ ...workspace, path: '/renamed' }] })
  assert.equal(frame.parentNode.hidden, false)
  assert.equal(frame.loads, 1)
  assert.equal(frames.length, 1)
  assert.equal(calls.length, 1)
})

test('last visible pane takes over; Show here takes it back, then falls back when hidden', async t => {
  const { render, frames, buttons, click } = await setup(t)
  await render([['left', 'a']])
  const [frame] = frames
  const left = frame.parentNode
  await render([['left', 'a'], ['right', 'a']])
  const right = frame.parentNode
  assert.notEqual(left, right)
  assert.deepEqual(buttons(0), ['Show here'])
  await click('Show here')
  assert.equal(frame.parentNode, left)
  assert.deepEqual(buttons(1), ['Show here'])
  await render([['left', 'a', false], ['right', 'a']])
  assert.equal(frame.parentNode, right)
  assert.equal(frame.loads, 1)
})

test('workspace deletion removes only its own parked frame, not during an incomplete snapshot', async t => {
  const { render, frames } = await setup(t)
  await render([['one', 'a']])
  await render([['two', 'c']])
  assert.equal(frames.length, 2)
  await render([], { items: [], phase: 'loading' })
  assert.ok(frames.every(frame => frame.parentNode))
  await render([], { items: [second] })
  assert.equal(frames[0].parentNode, null)
  assert.ok(frames[1].parentNode)
})

test('no workspace and unsupported browser give localized empty states without starting the service', async t => {
  const normal = await setup(t)
  await normal.render([['tab', 'unknown']], { language: 'zh' })
  assert.match(normal.text(), /此会话不属于任何工作区/)
  const old = await setup(t, { supported: false })
  await old.render([['tab', 'a']])
  assert.match(old.text(), /Element.moveBefore/)
  assert.equal(normal.calls.length + old.calls.length, 0)
})

test('service errors can be retried, including with a live frame; only explicit reload navigates it', async t => {
  const failure = { status: 503, json: async () => ({ error: 'code-server executable not found' }) }
  const { render, click, select, calls, frames, text, menuItems } = await setup(t, { responses: [failure, success, failure] })
  await render([['tab', 'a']])
  assert.equal(frames.length, 0)
  assert.match(text(), /code-server executable not found/)
  await click('Retry')
  await select('Retry starting service')
  assert.match(text(), /code-server executable not found/)
  await click('Retry')
  assert.equal(calls.length, 4)
  assert.equal(frames.length, 1)
  assert.equal(frames[0].loads, 1)
  await select('Reload IDE')
  assert.equal(frames[0].loads, 1)
  await select('Reload IDE', true)
  assert.equal(frames[0].loads, 2)
  await render([['tab', 'a']], { kind: 'files' })
  assert.equal(menuItems().length, 0)
})

test('destruction needs confirmation and stays stopped across tab recreation until Open IDE', async t => {
  const { render, select, frames, click, calls } = await setup(t)
  await render([['tab', 'a']])
  await select('Destroy instance')
  assert.ok(frames[0].parentNode)
  await select('Destroy instance', true)
  assert.equal(frames[0].parentNode, null)
  await render([])
  await render([['new', 'b']])
  assert.equal(calls.length, 1)
  await click('Open IDE')
  assert.equal(frames.length, 2)
})

test('concurrent panes share startup; a late result cannot resurrect a destroyed IDE', async t => {
  const { promise, resolve } = Promise.withResolvers()
  const { render, select, calls, frames } = await setup(t, { responses: [promise] })
  await render([['left', 'a'], ['right', 'a']])
  assert.equal(calls.length, 1)
  await select('Destroy instance', true)
  await act(async () => { resolve(success) })
  assert.equal(frames.length, 0)
})
