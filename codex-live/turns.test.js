import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { createTurns } from './turns.js'

function setup(onChange = () => {}) {
  const ctx = new EventEmitter()
  const turns = createTurns(ctx, onChange)
  return {
    ...turns,
    start(id, parentSession, origin = 'subagent') {
      ctx.emit('session/event', { id, header: { parentSession, origin } }, { type: 'turn/start' })
    },
    end: id => ctx.emit('session/event', { id }, { type: 'turn/end' }),
    dispose: id => ctx.emit('session/disposed', { id }),
    spawn: (id, parentSessionId) => ctx.emit('subagent/start', { id, parentSessionId }),
    click: id => turns.release(id, turns.status(id).ticket),
  }
}

test('a live ancestor covers existing and future subtrees until its own turn ends', () => {
  const t = setup()
  t.start('root')
  t.start('other-model', 'root')
  t.end('other-model')
  t.dispose('other-model')
  t.end('root')
  t.start('root')
  t.start('leaf', 'other-model')
  const done = t.block('leaf')
  assert.equal(t.status('root').blocked, true)
  t.click('root')
  assert.deepEqual(t.status('leaf'), { blocked: false, ticket: null })
  assert.equal(t.allowed('leaf'), true)
  done()
  t.end('leaf')
  t.start('leaf', 'other-model')
  t.spawn('new', 'leaf')
  t.start('side', 'root', 'side')
  assert.equal(t.allowed('root'), true)
  assert.equal(t.allowed('new'), true)
  assert.equal(t.allowed('side'), false)
  t.end('root')
  assert.equal(t.allowed('leaf'), false)
  assert.equal(t.allowed('new'), false)
})

test('an idle ancestor grants each waiting subtree its own turn, not future siblings', () => {
  const t = setup()
  t.start('a', 'root')
  t.start('b', 'root')
  t.start('c', 'root')
  t.block('a')
  t.block('b')
  t.click('root')
  t.spawn('new', 'a')
  assert.equal(t.allowed('new'), true)
  assert.equal(t.allowed('root'), false)
  assert.equal(t.allowed('c'), false)
  t.end('a')
  assert.equal(t.allowed('new'), false)
  assert.equal(t.allowed('b'), true)
  t.dispose('b')
  assert.equal(t.allowed('b'), false)
})

test('child release leaves parent and siblings waiting; account switch revokes grants and tickets', () => {
  const changes = []
  const t = setup(() => changes.push(t.allowed('a')))
  t.start('root')
  t.start('a', 'root')
  t.start('b', 'root')
  t.block('root')
  t.block('a')
  t.block('b')
  const ticket = t.status('a').ticket
  assert.equal(typeof ticket, 'string')
  t.release('root', ticket)
  t.release('a', ticket)
  assert.equal(t.status('root').blocked, true)
  assert.equal(t.status('b').blocked, true)
  const stale = t.status('b').ticket
  t.clearGrants()
  t.release('a', ticket)
  t.release('b', stale)
  assert.equal(t.allowed('b'), false)
  assert.deepEqual(changes, [true, false])
})

test('parallel waits survive independent cleanup; old clicks and cleanup cannot affect a later turn', () => {
  const t = setup()
  t.start('child', 'root')
  const first = t.block('child')
  const second = t.block('child')
  first()
  first()
  const stale = t.status('root').ticket
  assert.ok(stale)
  t.end('child')
  t.start('child', 'root')
  t.block('child')
  second()
  t.release('root', stale)
  assert.equal(t.allowed('child'), false)
  t.click('root')
  assert.equal(t.allowed('child'), true)
})

test('an idle ticket cannot authorize a new parent turn while the same child is waiting', () => {
  const t = setup()
  t.start('child', 'root')
  t.block('child')
  const idle = t.status('root').ticket
  t.start('root')
  t.release('root', idle)
  assert.equal(t.allowed('child'), false)
  t.click('root')
  assert.equal(t.allowed('root'), true)
})

test('without a turn start, release is bounded by the registered requests', () => {
  const t = setup()
  const done = t.block('restored')
  t.click('restored')
  assert.equal(t.allowed('restored'), true)
  done()
  assert.equal(t.allowed('restored'), false)
})
