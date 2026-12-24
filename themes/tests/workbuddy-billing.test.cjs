const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { randomUUID } = require('node:crypto')
const { setImmediate: settle } = require('node:timers/promises')

const bridge = fs.readFileSync(require.resolve('../../shared/companion/workbuddy-renderer.js'), 'utf8')

function openBridge(t, account, listScope = async () => ({ items: [] }), get, clock = Date) {
  const events = new Map()
  const conversations = { on: (name, listener) => events.set(name, listener), onConversationChanged() {}, listScope, get }
  const wb = { account, conversations, on(name, listener) { events.set(name, listener) } }
  const window = { wb }
  vm.runInNewContext(bridge, { window, crypto: { randomUUID }, Date: clock, setTimeout, clearTimeout, setInterval, clearInterval })
  const pet = window.__closureCompanionBridge
  t.after(() => pet.dispose())
  return { snapshot: () => pet.snapshot().billing, changeAccount: () => events.get('wb.account.changed')(),
    state: () => structuredClone(pet.snapshot()), emit: (name, ...args) => events.get(name)(...args) }
}

function request(id, promptTokens, completionTokens) {
  return { id, state: 'completed', userMessage: 'private prompt', assistantMessage: 'private reply',
    usage: { totalTokens: promptTokens, details: { promptTokens, completionTokens, promptCacheHitTokens: 10 } } }
}

test('WorkBuddy sums request details across overlapping pages and drops message contents', async t => {
  const calls = []
  const older = request('old', 20, 22), newest = request('last', 36197, 761)
  const pet = openBridge(t, { billing: async () => ({ creditsLeft: 0 }) },
    async () => ({ items: [{ id: 'main', state: 'idle' }, { id: 'child', parentConversationId: 'main', state: 'idle' }] }),
    async id => ({ requests: async query => {
      calls.push([id, query.pageCursor])
      return query.pageCursor === 'next'
        ? { items: [older, newest], hasOlder: false, total: 2 }
        : { items: [newest], hasOlder: true, nextPageCursor: 'next', total: 2 }
    } }))
  await settle()
  const state = pet.state()
  assert.deepEqual(calls, [['main', undefined], ['main', 'next']])
  assert.deepEqual(state.sessions[0].usage, { total: 37000, turn: 36958, baseline: true })
  assert.equal(state.sessions[0].endKind, 'completed')
  assert.equal(state.events.length, 0)
  assert.doesNotMatch(JSON.stringify(state), /private prompt|private reply|promptTokens/)
})

test('WorkBuddy waits for final usage, ignores context and does not reuse the previous request', async t => {
  let now = 100, items = [request('first', 20, 22)]
  const pet = openBridge(t, { billing: async () => ({ creditsLeft: 0 }) },
    async () => ({ items: [{ id: 'main', state: 'idle' }] }),
    async () => ({ requests: async () => ({ items }) }), { now: () => now })
  await settle()
  const change = to => pet.emit('wb:conversation:stateChange', { conversationId: 'main', to })
  change('working')
  pet.emit('requestUpdated', 'main', 'second', 'm', { sessionUpdate: 'usage_update', used: 36197 })
  change('idle')
  await settle()
  const usage = () => pet.state().sessions[0].usage
  assert.deepEqual(usage(), { total: 42 })
  items.push(request('second', 36197, 761))
  now += 1100
  pet.state()
  await settle()
  assert.deepEqual(usage(), { total: 37000, turn: 36958, baseline: false })
  change('idle')
  assert.equal(usage().total, 37000)
  assert.deepEqual(pet.state().events.map(e => e.kind), ['start', 'end'])
})

test('WorkBuddy discards late usage on a new turn or removal', async t => {
  let finish
  const pet = openBridge(t, { billing: async () => ({ creditsLeft: 0 }) },
    async () => ({ items: [{ id: 'main', state: 'idle' }] }),
    async () => ({ requests: () => new Promise(resolve => { finish = resolve }) }))
  await settle()
  pet.emit('wb:conversation:stateChange', { conversationId: 'main', to: 'working' })
  finish({ items: [request('r1', 10, 10)] })
  await settle()
  assert.equal(pet.state().sessions[0].usage, undefined)
  pet.emit('wb:conversation:stateChange', { conversationId: 'main', to: 'idle' })
  await settle()
  pet.emit('wb:conversations:listChanged', { deleted: ['main'] })
  finish({ items: [request('r2', 20, 20)] })
  await settle()
  assert.deepEqual(pet.state().sessions, [])
})

test('WorkBuddy billing preserves zero, unlimited and signed-out as distinct states', async t => {
  let response = { creditsLeft: 0, creditsTotal: 200, resources: [{ private: true }] }
  const pet = openBridge(t, { billing: async () => response, status: async () => 'unauthenticated' })
  assert.equal(pet.snapshot().status, 'checking')
  await settle()
  assert.equal(JSON.stringify(pet.snapshot()), '{"status":"ready","balance":"0"}')
  for (const [value, expected] of [
    [{ creditsLeft: -1, unlimited: true }, { status: 'ready', unlimited: true }],
    [undefined, { status: 'signed-out' }],
  ]) {
    response = value
    pet.changeAccount()
    assert.equal(pet.snapshot().status, 'checking')
    await settle()
    assert.deepEqual(JSON.parse(JSON.stringify(pet.snapshot())), expected)
  }
})

test('a billing response from the previous WorkBuddy account is discarded', async t => {
  let complete, calls = 0
  const pet = openBridge(t, {
    billing: () => ++calls === 1 ? new Promise(resolve => { complete = resolve }) : Promise.resolve({ creditsLeft: '2.75' }),
    status: async () => 'authenticated',
  })
  pet.snapshot()
  pet.changeAccount()
  complete({ creditsLeft: 99 })
  await settle()
  assert.equal(pet.snapshot().status, 'checking')
  await settle()
  assert.equal(pet.snapshot().balance, '2.75')
})

test('WorkBuddy keeps the live title while a question is answered and the task ends', async t => {
  const pet = openBridge(t, { billing: async () => ({ creditsLeft: 0 }) })
  await settle()
  const main = { id: 'a', title: '测试任务', state: 'working', transport: 'local' }
  pet.emit('wb:conversations:listChanged', { added: [main] })
  const chunk = data => pet.emit('requestUpdated', 'a', 'request', 'message', data)
  chunk({ sessionUpdate: 'agent_message_chunk' })
  chunk({ sessionUpdate: 'tool_call', toolCallId: 'q', name: 'AskUserQuestion' })
  pet.emit('wb:conversation:infoChange', { info: { ...main, title: '已改名', state: 'pending' } })
  chunk({ sessionUpdate: 'tool_call_update', toolCallId: 'q', status: 'completed' })
  pet.emit('wb:conversation:stateChange', { conversationId: 'a', to: 'idle' })
  const result = pet.state()
  assert.equal(result.sessions[0].title, '已改名')
  assert.deepEqual(result.events.map(e => e.kind), ['start', 'mode', 'mode', 'question', 'tool', 'answer', 'end'])
  assert.equal(result.events.at(-1).data.kind, 'completed')
})

test('only confirmed local top-level conversations can publish WorkBuddy activity', async t => {
  let finishList
  const pet = openBridge(t, { billing: async () => ({ creditsLeft: 0 }) },
    () => new Promise(resolve => { finishList = resolve }))
  const main = { id: 'main', title: '项目文档', state: 'idle', transport: 'local' }
  const child = { id: 'child', state: 'idle', parentConversationId: 'main' }
  const hidden = { id: 'hidden', state: 'idle', visibility: 'hidden' }
  const cloud = { id: 'cloud', state: 'idle', transport: 'cloud' }
  const activity = id => {
    pet.emit('wb:conversation:stateChange', { conversationId: id, to: 'working' })
    pet.emit('requestUpdated', id, 'r', 'm', { type: 'agent_message_chunk' })
    pet.emit('wb:conversation:permission', { conversationId: id, permission: { category: 'question', id: 'q' } })
  }
  activity('unknown')
  pet.emit('wb:conversations:listChanged', { added: [main, child, hidden, cloud] })
  for (const row of [main, child, hidden, cloud]) activity(row.id)
  assert.deepEqual(pet.state().sessions.map(row => row.id), ['main'])
  assert.equal(pet.state().sessions[0].title, '项目文档')
  assert.deepEqual(pet.state().events.map(event => [event.id, event.kind]),
    [['main', 'start'], ['main', 'mode'], ['main', 'question']])
  pet.emit('wb:conversation:infoChange', { info: { ...main, visibility: 'hidden' } })
  pet.emit('wb:conversation:infoChange', { info: { id: 'main', state: 'working' } })
  activity('main')
  finishList({ items: [main] })
  await settle()
  assert.deepEqual(pet.state().sessions, [])
  assert.deepEqual(pet.state().events, [])
  pet.emit('wb:conversations:listChanged', { added: [main] })
  activity('main')
  assert.equal(pet.state().events.length, 3)
  pet.emit('wb:conversations:listChanged', { deleted: ['main'] })
  activity('main')
  assert.deepEqual(pet.state().sessions, [])
  assert.deepEqual(pet.state().events, [])
})
