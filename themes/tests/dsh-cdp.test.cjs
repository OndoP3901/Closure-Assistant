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
  let attach, detach
  module.apply({
    effect() {},
    inject(names, callback) {
      assert.deepEqual(Array.from(names), ['remote', 'remote:session'])
      attach = () => callback({
        remote: { session },
        effect(start) { detach = start() },
      })
      attach()
    },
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
      account: { getBalance },
      get session() { throw Error('cannot get property "remote:session" without inject') },
    },
  })
  const update = (theme = false, linked = true) =>
    JSON.parse(JSON.stringify(browser.__closureDsh.update({ theme, linked })))
  t.after(() => browser.__closureDsh.dispose())
  return { update, notifications, changes, attach, detach: () => detach() }
}

test('DSH 0.4 restores an existing turn via the scoped session service without replaying alerts', async t => {
  const summary = { sessionId: 'opened', agentAvailable: true, running: false, updatedAt: 100 }
  const projection = { asOfSeq: 29, values: {
    title: '原有任务', tokenUsage: { uncachedInputTokens: 30531, outputTokens: 85, cacheReadTokens: 0, cacheWriteTokens: 0 },
    userQuestions: { active: [] },
  } }
  const records = [
    { event: { type: 'turn/start', seq: 10, time: 100 } },
    { event: { type: 'assistant/message', seq: 27, time: 119, data: { usage: { totalTokens: 30616 } } } },
    { event: { type: 'turn/end', seq: 29, time: 120, data: { reason: { kind: 'completed' } } } },
  ]
  const { update, attach, detach } = openBridge(t, {
    list: async () => ({ ok: true, value: { items: [summary] } }),
    async *follow() {
      yield { type: 'snapshot', records, cursor: 29, projections: projection }
    },
  })
  detach()
  update()
  await settle()
  assert.equal(update().state.conversations.length, 0)
  attach()
  update()
  await settle()
  const { state } = update()
  const [row] = state.conversations
  assert.equal(row.title, '原有任务')
  assert.equal(row.lastActivityAt, 120)
  assert.equal(row.taskEnded, true)
  assert.deepEqual(row.turnEnd, { kind: 'completed', seq: 0 })
  assert.equal(state.turnEnd.seq, 0)
  assert.equal(row.turnStartSeq, 0)
  assert.deepEqual(row.closureCompanion.tokenUsage, { total: 30616, turn: null, scope: 'conversation' })
  detach()
  summary.running = true
  projection.values.userQuestions.active = [{ state: 'open' }]
  attach()
  update()
  await settle()
  const resumed = update().state.conversations[0]
  assert.equal(resumed.work.active, true)
  assert.equal(resumed.waiting, true)
  assert.equal(resumed.taskEnded, undefined)
})

test('DSH reopens a stalled stream when a newer list contradicts its running state', async t => {
  const summary = { sessionId: 'recover', agentAvailable: true, running: true, updatedAt: 1,
    projections: { kind: 'sequenced', asOfSeq: 1, values: { title: '恢复测试' } } }
  let opened = 0
  const { update, notifications } = openBridge(t, {
    list: async () => ({ ok: true, value: { items: [summary] } }),
    async *follow(request, signal) {
      opened++
      const records = opened === 1 ? [] : [
        { event: { type: 'turn/end', seq: 2, time: Date.now(), data: { reason: { kind: 'completed' } } } },
      ]
      yield { type: 'snapshot', cursor: summary.projections.asOfSeq, records }
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    },
  })
  update()
  await settle()
  assert.equal(update().state.conversations[0].work.active, true)
  summary.running = false
  summary.projections.asOfSeq = 2
  notifications.emit('api-session/status', summary.sessionId, false)
  update()
  await settle()
  assert.equal(opened, 2)
  const [row] = update().state.conversations
  assert.equal(row.work.active, false)
  assert.deepEqual(row.turnEnd, { kind: 'completed', seq: 1 })
})

test('DSH desktop observes native wallet and task data without loading a companion plugin', async t => {
  const stream = new EventEmitter()
  const id = 'session-test'
  const expectedPrompt = 'private test prompt'
  let tracked = 0
  let pendingBalance = { ok: true, value: { status: 'ready', value: [{ currency: 'CNY', balance: '0' }],
    bonusWallets: [{ currency: 'USD', balance: '12.34', note: 'private field' }] } }
  const { update, changes, notifications } = openBridge(t, {
    list: async () => ({ ok: true, value: { items: [
      { sessionId: id, title: '任务列表', agentAvailable: true },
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
  assert.equal(session.title, '任务列表')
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
  const summary = { sessionId: 'existing', running: true, updatedAt: 1, projections: { kind: 'cached', values: { title: '旧名称' } } }
  const projection = (asOfSeq, output) => ({ asOfSeq, values: { title: '任务名称', tokenUsage: {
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
  assert.equal(update().state.conversations[0].title, '任务名称')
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
  stream.emit('frame', frame(14, 'session/title', { title: '新名称' }))
  await settle()
  notifications.emit('api-session/added', { ...summary, projections: { kind: 'sequenced', ...projection(13, 27) } })
  notifications.emit('api-session/added', summary)
  assert.equal(update().state.conversations[0].title, '新名称')
  assert.equal(update().state.conversations[0].work.active, true)
})

test('DSH uses projection titles from cached and live session lists', async t => {
  const { update, notifications } = openBridge(t, {
    list: async () => ({ ok: true, value: { items: [
      {sessionId:'a', running:true, projections:{kind:'cached', asOfSeq:99, values:{title:'已有标题'}}},
      {sessionId:'b', running:true, projections:{kind:'sequenced', asOfSeq:2, values:{title:'另一个任务'}}},
    ] } }),
    async *follow() {},
  })
  update()
  await settle()
  const title = id => update().state.conversations.find(row => row.id === id).title
  assert.equal(title('a'), '已有标题')
  assert.equal(title('b'), '另一个任务')
  notifications.emit('api-session/added', {sessionId:'a', running:true, projections:{kind:'sequenced', asOfSeq:2, values:{title:'实时标题'}}})
  assert.equal(title('a'), '实时标题')
})

test('DSH exposes pending input, answers, termination and a clean next turn', async t => {
  const stream = new EventEmitter()
  const { update } = openBridge(t, {
    list: async () => ({ ok: true, value: { items: [{ sessionId: 'local', agentAvailable: true }] } }),
    async *follow(request, signal) {
      for await (const [frame] of on(stream, 'frame', { signal })) yield frame
    },
  })
  update()
  await settle()
  let seq = 0
  async function send(type, data = {}) {
    stream.emit('frame', { type: 'event', event: { seq: ++seq, time: Date.now(), type, data } })
    await settle()
    return update().state.conversations[0]
  }
  await send('turn/start')
  const pending = await send('tool/call', { name: 'ask_user_question', callId: 'a' })
  assert.equal(pending.waiting, true)
  const answered = await send('user/message', { source: { kind: 'user-question-reply', outcome: 'answered' } })
  assert.equal(answered.waiting, false)
  const failed = await send('turn/end', { reason: { kind: 'error' } })
  assert.equal(failed.turnEnd.kind, 'error')
  assert.equal(failed.work.active, false)
  const next = await send('turn/start')
  assert.equal(next.waiting, false)
  assert.equal(next.work.active, true)
  assert.equal((await send('turn/end', { reason: { kind: 'completed' } })).turnEnd.kind, 'completed')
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
