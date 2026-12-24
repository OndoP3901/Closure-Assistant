const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')
const { setImmediate: settle } = require('node:timers/promises')

const source = fs.readFileSync(path.join(__dirname, '../../shared/companion/codex-renderer.js'), 'utf8')

test('Codex observer exports only local task metadata and account limits', async t => {
  const listeners = new Map()
  const requests = []
  const page = {
    location: { protocol: 'app:', hostname: '-', pathname: '/index.html', origin: 'app://-' },
    crypto, setInterval, clearInterval, setTimeout, clearTimeout,
    electronBridge: { sendMessageFromView: async request => requests.push(request) },
    addEventListener: (type, callback) => listeners.set(type, callback),
    removeEventListener: type => listeners.delete(type),
  }
  page.window = page.top = page
  const context = vm.createContext(page)
  assert.equal(vm.runInContext(source, context), true)
  const window = vm.runInContext('window', context)
  const observer = page.__closureCodexObserver
  t.after(() => observer.dispose())
  let state = observer.snapshot('', 0, true)
  await settle()
  assert.deepEqual(requests.map(entry => entry.request.method), ['thread/list', 'account/rateLimits/read'])
  const send = (data, origin = 'app://-', hostId = 'local') =>
    listeners.get('message')({ source: window, origin, data: { hostId, ...data } })
  const notice = (method, params, origin, hostId) =>
    send({ type: 'mcp-notification', method, params }, origin, hostId)
  const reply = (method, result) => send({
    type: 'mcp-response', message: { id: requests.find(entry => entry.request.method === method).request.id, result },
  })
  reply('thread/list', { data: [] })
  reply('account/rateLimits/read', { rateLimits: {
    limitId: 'codex', primary: { usedPercent: 20, windowDurationMins: 300, resetsAt: 1800000000, extra: 'private' },
  }, key: 'private' })
  const turn = { threadId: 'thread-a', turnId: 'turn-a' }
  notice('turn/started', { ...turn, turn: { id: 'turn-a', prompt: 'private' } })
  notice('item/agentMessage/delta', { ...turn, delta: 'private' })
  notice('item/completed', { ...turn, item: {
    type: 'commandExecution', id: 'cmd-a', command: 'private', aggregatedOutput: 'private', exitCode: 1, status: 'failed',
  } })
  notice('thread/tokenUsage/updated', { ...turn, tokenUsage: { total: { totalTokens: 100 }, last: { totalTokens: 15 } } })
  notice('turn/completed', { ...turn, turn: { id: 'turn-a', status: 'completed', items: ['private'] } })
  notice('turn/started', { ...turn, turn: { id: 'fake' } }, 'https://example.com')
  notice('turn/started', { ...turn, turn: { id: 'remote' } }, undefined, 'ssh')
  state = JSON.parse(JSON.stringify(observer.snapshot(state.instance, 0, true)))
  assert.deepEqual(state.events.map(event => event.kind), ['start', 'output', 'tool', 'usage', 'end'])
  assert.equal(state.events[2].exitCode, 1)
  assert.equal(state.events[3].total, 100)
  assert.equal(state.quota.rateLimits.primary.usedPercent, 20)
  assert.doesNotMatch(JSON.stringify(state), /private|fake|remote/)
  assert.equal(observer.snapshot(state.instance, 5, false).events.length, 0)
  assert.equal(observer.snapshot(state.instance, 5, false).quota, undefined)
  notice('account/rateLimits/updated', { rateLimits: { limitId: 'codex', primary: null, secondary: null } })
  assert.equal(observer.snapshot(state.instance, 5, true).quota.rateLimits.primary.usedPercent, 20)
  notice('thread/name/updated', { threadId: 'thread-a', threadName: '单元测试', preview: 'private' })
  const renamed = observer.snapshot(state.instance, 5, false).events
  assert.equal(renamed[0].title, '单元测试')
  assert.doesNotMatch(JSON.stringify(renamed), /private/)
  notice('account/updated', {})
  const switched = observer.snapshot(state.instance, 5, true)
  assert.equal(switched.accountGeneration, 1)
  assert.equal(switched.quota, undefined)
})

test('Codex only requests local quota for official accounts after Electron drops mcp-request', async t => {
  let attempts = 0
  const page = {
    location: { protocol: 'app:', hostname: '-', pathname: '/index.html', origin: 'app://-' },
    crypto, setInterval, clearInterval, setTimeout, clearTimeout,
    electronBridge: { sendMessageFromView() {
      attempts++
      throw Error('"mcp-request" is not implemented in Electron.')
    } },
    addEventListener() {}, removeEventListener() {},
  }
  page.window = page.top = page
  vm.runInNewContext(source, page)
  const observer = page.__closureCodexObserver
  t.after(() => observer.dispose())
  observer.snapshot('', 0, false)
  await settle()
  assert.equal(observer.snapshot('', 0, false).needsLocalQuota, false)
  assert.equal(observer.snapshot('', 0, true).needsLocalQuota, true)
  assert.equal(attempts, 1)
})
