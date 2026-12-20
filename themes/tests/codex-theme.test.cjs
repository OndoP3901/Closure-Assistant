const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const test = require('node:test')
const vm = require('node:vm')

test('a renderer timeout preserves the mounted Codex theme and retries a lightweight check', async () => {
  const source = await fs.readFile(require.resolve('../codex/attach.cjs'), 'utf8')
  const port = 19338
  const browser = `ws://127.0.0.1:${port}/devtools/browser/test`
  const page = `ws://127.0.0.1:${port}/devtools/page/test`
  const state = []
  const calls = []
  const errors = []
  const anchor = { closed: false, close() { this.closed = true } }
  const client = {
    closed: false,
    async send(method) {
      calls.push(method)
      return { identifier: 'test-script' }
    },
    close() { this.closed = true },
  }
  let attempts = 0
  let polls = 0
  const modules = {
    'node:fs/promises': {},
    './official-runtime.cjs': { async writeJson(_path, data) { state.push(data) } },
    './cdp.cjs': {
      async connect(endpoint) {
        assert.ok(endpoint === browser || endpoint === page)
        return endpoint === browser ? anchor : client
      },
      async evaluate(_client, expression) {
        calls.push(expression)
        if (++attempts === 2) throw new Error('CDP command timeout: Runtime.evaluate')
        return { installed: true, shellReady: true }
      },
    },
    './renderer-payload.cjs': { async buildPayload() { return 'test payload' } },
    'node:util': { parseArgs: () => ({ values: { port: String(port), browser, state: 'test' } }) },
  }
  await vm.runInNewContext(source, {
    require: name => modules[name],
    process: { pid: 1 },
    console: { error: (...args) => errors.push(args) },
    AbortSignal,
    fetch: async () => ({
      json: async () => [{ type: 'page', url: 'app://-/index.html', id: 'page', webSocketDebuggerUrl: page }],
    }),
    setTimeout(callback) {
      if (++polls === 3) anchor.closed = true
      queueMicrotask(callback)
    },
  })
  assert.deepEqual(calls, [
    'Page.enable',
    'Page.addScriptToEvaluateOnNewDocument',
    'test payload',
    'window.__closurePageDecoration?.snapshot()',
    'window.__closurePageDecoration?.snapshot()',
  ])
  assert.equal(errors.length, 1)
  assert.equal(state[2].targets[0].error, 'CDP command timeout: Runtime.evaluate')
  assert.equal(state[3].targets[0].installed, true)
  assert.equal(state.at(-1).running, false)
})

test('an updated theme is retried when the first evaluation times out', async () => {
  const source = await fs.readFile(require.resolve('../codex/attach.cjs'), 'utf8')
  const port = 19338
  const browser = `ws://127.0.0.1:${port}/devtools/browser/test`
  const page = `ws://127.0.0.1:${port}/devtools/page/test`
  const reads = []
  const states = []
  const anchor = { closed: false, close() { this.closed = true } }
  const client = {
    closed: false,
    async send() { return { identifier: 'test-script' } },
    close() { this.closed = true },
  }
  let revision = 'old'
  let applied = 'old'
  let polls = 0
  const modules = {
    'node:fs/promises': {},
    './official-runtime.cjs': { async writeJson(_path, data) { states.push(data) } },
    './cdp.cjs': {
      async connect(endpoint) { return endpoint === browser ? anchor : client },
      async evaluate(_client, expression) {
        reads.push(expression)
        if (expression === 'new' && polls === 1) throw new Error('CDP command timeout: Runtime.evaluate')
        if (expression === 'new') applied = 'new'
        return { installed: true, revision: applied }
      },
    },
    './renderer-payload.cjs': { async buildPayload() { return revision } },
    'node:util': { parseArgs: () => ({ values: { port: String(port), browser, state: 'test' } }) },
  }
  await vm.runInNewContext(source, {
    require: name => modules[name], process: { pid: 1 }, console: { error() {} }, AbortSignal,
    fetch: async () => ({
      json: async () => [{ type: 'page', url: 'app://-/index.html', id: 'page', webSocketDebuggerUrl: page }],
    }),
    setTimeout(callback) {
      if (++polls === 1) revision = 'new'
      if (polls === 4) anchor.closed = true
      queueMicrotask(callback)
    },
  })
  assert.deepEqual(reads, ['old', 'new', 'new', 'window.__closurePageDecoration?.snapshot()'])
  assert.equal(states[2].targets[0].error, 'CDP command timeout: Runtime.evaluate')
  assert.equal(states[3].targets[0].revision, 'new')
})
