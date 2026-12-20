const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { once, on, EventEmitter } = require('node:events')
const { setImmediate: settle } = require('node:timers/promises')
const { createLinkedState } = require('../../shared/companion/linked-state.cjs')

function openBridge(t, session, getBalance = async () => ({ ok: true, value: null }), clock = Date) {
  const source = fs.readFileSync(path.join(__dirname, '../dsh/renderer.js'), 'utf8')
  const browser = {
    location: { protocol: 'dsh-app:', hostname: 'app' },
    document: { body: {} }, crypto, AbortController, AbortSignal, createLinkedState, Date: clock,
  }
  browser.window = browser.top = browser
  vm.createContext(browser)
  vm.runInContext(`${source}\ninstallDshBridge(() => () => {}, createLinkedState)`, browser)
  let module
  browser.__ModuleLoader__ = { load: registration => { module = registration.factory() } }
  browser.__ModuleLoader__.load({
    id: '@deepseek-ai/dsh-client-ui-settings-account',
    factory: () => ({ apply() {} }),
  })
  const notifications = new EventEmitter()
  const changes = new EventEmitter()
  module.apply({
    effect() {},
    on: (name, listener) => {
      changes.on(name, listener)
      return () => changes.off(name, listener)
    },
    locale: { getSnapshot: () => ({ active: 'zh-CN' }) },
    get: name => name === 'accountUi' ? { clientMetadata: locale => ({ locale }) } : undefined,
    remote: {
      $on: (name, listener) => {
        notifications.on(name, listener)
        return () => notifications.off(name, listener)
      },
      account: { getBalance }, session,
    },
  })
  const update = (theme = false, linked = true) =>
    JSON.parse(JSON.stringify(browser.__closureDsh.update({ theme, linked })))
  t.after(() => browser.__closureDsh.dispose())
  return { update, notifications, changes }
}

test('DSH desktop observes native wallet and task data without loading a companion plugin', async t => {
  const stream = new EventEmitter()
  const id = 'session-test'
  const expectedPrompt = 'private test prompt'
  let tracked = 0
  let pendingBalance = { ok: true, value: { status: 'ready', value: [{ currency: 'CNY', balance: '0' }],
    bonusWallets: [{ currency: 'USD', balance: '12.34', note: 'private field' }] } }
  const { update, changes, notifications } = openBridge(t, {
    list: async () => ({ ok: true, value: { items: [
      { sessionId: id, agentAvailable: true },
      { sessionId: 'child', origin: 'subagent', running: true },
    ] } }),
    async *follow(request, signal) {
      assert.equal(request.address.sessionId, id)
      assert.equal(request.assistantStream, true)
      const frames = on(stream, 'frame', { signal })
      tracked++
      yield { type: 'snapshot', records: [], cursor: 0, header: {} }
      for await (const [frame] of frames) yield frame
    },
  }, async () => pendingBalance)
  assert.equal(update(true).themed, true)
  await settle()
  assert.equal(tracked, 1)
  assert.equal(update().themed, false)
  assert.deepEqual(update().balance, {
    status: 'ready', wallets: [{ currency: 'CNY', balance: '0' }],
    bonusWallets: [{ currency: 'USD', balance: '12.34' }],
  })

  const emit = (seq, type, data) => stream.emit('frame', {
    type: 'event', event: { seq, type, time: Date.now(), data },
  })
  emit(1, 'turn/start', {})
  emit(2, 'user/message', { content: expectedPrompt })
  stream.emit('frame', { type: 'assistant-stream', frame: { type: 'chunk', chunk: { type: 'text-delta', text: 'private reply' } } })
  await settle()
  assert.equal(update().state.conversations[0].work.mode, 'outputting')
  emit(3, 'assistant/message', { usage: { totalTokens: 23 } })
  emit(3, 'assistant/message', { usage: { totalTokens: 23 } })
  emit(4, 'tool/call', { name: 'read_file', callId: 'test' })
  emit(5, 'tool/result', { message: { toolCallId: 'test', isError: true } })
  emit(6, 'turn/end', { reason: { kind: 'completed' } })
  await settle()
  const { state } = update()
  const [session] = state.conversations
  assert.equal(session.turnStartSeq, 1)
  assert.equal(session.turnEnd.kind, 'completed')
  assert.equal(session.turnEnd.seq, 1)
  assert.deepEqual(session.tools, { ok: 0, fail: 1 })
  assert.deepEqual(session.closureCompanion.tokenUsage, { turn: 23, total: 23, scope: 'observed' })
  assert.doesNotMatch(JSON.stringify(state), /private test prompt|private reply/)

  await settle()
  pendingBalance = { ok: true, value: null }
  changes.emit('account-ui/change', { view: { status: 'signed-out' } }, true)
  assert.equal(update().balance.status, 'signed-out')
  await settle()
  assert.equal(update().balance.status, 'signed-out')
  const closed = once(stream, 'removeListener')
  assert.equal(update(false, false).state, undefined)
  await closed
  assert.equal(notifications.listenerCount('api-session/added'), 0)
})

test('DSH combines the durable conversation total with live usage once across overlapping snapshots', async t => {
  const stream = new EventEmitter()
  const summary = { sessionId: 'existing', running: true, updatedAt: 1 }
  const projection = (asOfSeq, output) => ({ asOfSeq, values: { tokenUsage: {
    uncachedInputTokens: 50, outputTokens: output, cacheReadTokens: 20, cacheWriteTokens: 10,
  } } })
  const frame = (seq, type, data = {}) => ({ type: 'event', event: { seq, type, time: Date.now(), data } })
  const { update, notifications } = openBridge(t, {
    list: async () => ({ ok: true, value: { items: [summary] } }),
    async *follow(request, signal) {
      const frames = on(stream, 'frame', { signal })
      yield { type: 'snapshot', cursor: 10, hasMore: true, projections: projection(10, 20),
        records: [frame(10, 'assistant/message', { usage: { totalTokens: 4 } })] }
      for await (const [value] of frames) yield value
    },
  })
  const usage = () => update().state.conversations[0].closureCompanion.tokenUsage
  update()
  await settle()
  assert.deepEqual(usage(), { total: 100, turn: null, scope: 'conversation' })
  stream.emit('frame', frame(11, 'turn/start'))
  const message = frame(12, 'assistant/message', { usage: { totalTokens: 5 } })
  stream.emit('frame', message)
  stream.emit('frame', message)
  await settle()
  assert.deepEqual(usage(), { total: 105, turn: 5, scope: 'conversation' })
  notifications.emit('api-session/added', { ...summary, projections: { kind: 'sequenced', ...projection(10, 20) } })
  notifications.emit('api-session/added', { ...summary, projections: { kind: 'cached', ...projection(15, 50) } })
  assert.equal(usage().total, 105)
  notifications.emit('api-session/added', { ...summary, projections: { kind: 'sequenced', ...projection(13, 27) } })
  stream.emit('frame', frame(13, 'assistant/message', { usage: { totalTokens: 2 } }))
  await settle()
  assert.deepEqual(usage(), { total: 107, turn: 7, scope: 'conversation' })
})

test('DSH retains the newest 32 eligible sessions and only replaces changed subscriptions', async t => {
  let now = 100_000
  const items = Array.from({ length: 40 }, (_, index) => ({
    sessionId: 'chat-' + index, agentAvailable: true, running: false, updatedAt: now - index,
  }))
  const opened = [], closed = []
  let pendingList
  const { update, notifications } = openBridge(t, {
    list: async () => pendingList ?? { ok: true, value: { items: [...items] } },
    async *follow({ address }, signal) {
      opened.push(address.sessionId)
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
      closed.push(address.sessionId)
    },
  }, undefined, { now: () => now })
  const ids = () => update().state.conversations.map(row => row.id)
  update()
  await settle()
  assert.deepEqual(new Set(ids()), new Set(items.slice(0, 32).map(row => row.sessionId)))
  assert.equal(opened.length, 32)
  now += 5001
  items.reverse()
  update()
  await settle()
  assert.deepEqual([opened.length, closed.length], [32, 0])

  const promoted = items.find(row => row.sessionId === 'chat-39')
  promoted.running = true
  notifications.emit('api-session/status', promoted.sessionId, true)
  update()
  await settle()
  assert.deepEqual(opened.slice(32), ['chat-39'])
  assert.deepEqual(closed, ['chat-31'])
  assert.equal(ids().length, 32)

  let finishList
  pendingList = new Promise(resolve => { finishList = resolve })
  now += 5001
  update()
  notifications.emit('api-session/removed', 'chat-39')
  finishList({ ok: true, value: { items: [...items] } })
  await settle()
  assert.equal(opened.length, 33, 'a stale list reopened the removed session')
  pendingList = undefined
  items.splice(items.indexOf(promoted), 1)
  update()
  await settle()
  assert.deepEqual(opened.slice(33), ['chat-31'])
})

test('DSH discards a partial page registration and retries with a new connection', async () => {
  const { installBridge } = require('../dsh/desktop.cjs')
  let closed = 0
  const broken = {
    async send(method) {
      if (method === 'Page.addScriptToEvaluateOnNewDocument') throw Error('navigation')
    },
    close() { closed++ },
  }
  await assert.rejects(installBridge(broken, 'source'), /navigation/)
  assert.equal(closed, 1)
  const calls = []
  const script = await installBridge({
    async send(method, options) {
      calls.push([method, options])
      return { identifier: 'registered' }
    },
  }, 'source')
  assert.equal(script, 'registered')
  assert.deepEqual(calls, [
    ['Page.enable', undefined],
    ['Page.addScriptToEvaluateOnNewDocument', { source: 'source', runImmediately: true }],
  ])
})
