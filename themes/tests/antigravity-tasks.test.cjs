const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')
const { setImmediate: settle } = require('node:timers/promises')
const { createLinkedState } = require('../../shared/companion/linked-state.cjs')

const source = fs.readFileSync(path.resolve(__dirname, '../../shared/companion/antigravity-tasks.js'), 'utf8')

function fixture(initial, existing, { getCascadeTrajectory, focused, clock = Date } = {}) {
  let slice = { hasLoadedInitialSummaries: true, summaries: initial }
  const listeners = new Set()
  const store = {
    getState: () => ({ trajectorySummaries: slice, conversation: { convoState: { cascadeId: focused } } }),
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  }
  const shell = { '__reactFiber$test': { memoizedProps: { value: { store } },
    dependencies: { firstContext: { memoizedValue: { getCascadeTrajectory } } } } }
  const browser = { document: { querySelector: () => shell }, createLinkedState, crypto,
    setInterval, clearInterval, setTimeout, clearTimeout, Date: clock }
  browser.window = browser.top = browser
  browser.__closureAntigravityTasks = existing
  vm.runInNewContext(source, browser)
  const install = () => browser.installAntigravityTasks(createLinkedState)
  const initialSnapshot = install()
  const observer = browser.__closureAntigravityTasks
  return {
    update(summaries) {
      slice = { ...slice, summaries }
      for (const listener of listeners) listener()
      return observer.snapshot().conversations
    },
    stop: () => observer.dispose(),
    rows: () => observer.snapshot().conversations,
    listeners,
    initialSnapshot, install,
  }
}

const input = { type: 14, message: 'private prompt' }
function response(responseId, inputTokens, outputTokens) {
  return { type: 15, message: 'private reply', metadata: { modelUsage: {
    responseId, inputTokens, outputTokens, thinkingOutputTokens: 19n, responseOutputTokens: 9n,
  } } }
}

test('Antigravity 2.43 restores the selected title and usage without replaying history', async t => {
  const current = { status: 1, latestExecutorTerminationReason: 4, lastUserInputStepIndex: 2,
    stepCount: 5, annotations: { title: '  新标题  ' }, summary: 'private summary',
    lastModifiedTime: { seconds: 120n, nanos: 250000000 } }
  const calls = []
  const bridge = fixture({ main: current, older: current }, undefined, {
    focused: 'main',
    async getCascadeTrajectory({ cascadeId }) {
      calls.push(cascadeId)
      const last = response('unique-response', 17152n, 28n)
      return { trajectory: { cascadeId, steps: [input, response('old', '30', '12'), input, last, last] } }
    },
  })
  t.after(bridge.stop)
  await settle()
  const [row] = bridge.rows()
  assert.equal(row.title, '新标题')
  assert.equal(row.lastActivityAt, 120250)
  assert.equal(row.taskEnded, true)
  assert.deepEqual(row.turnEnd, { seq: 0, kind: 'completed' })
  assert.deepEqual(structuredClone(row.closureCompanion.tokenUsage),
    { total: 17222, turn: 17180, scope: 'conversation', baseline: true })
  assert.doesNotMatch(JSON.stringify(row), /private|unique-response/)
  assert.deepEqual(calls, ['main'])
  assert.equal(bridge.rows().length, 1)
  assert.equal(bridge.update({ main: { ...current, annotations: { title: '已改名' } } })[0].title, '已改名')
})

test('Antigravity refreshes final usage and discards delayed data from the running turn', async t => {
  const calls = []
  const bridge = fixture({}, undefined, {
    getCascadeTrajectory: () => new Promise(resolve => calls.push(resolve)),
  })
  t.after(bridge.stop)
  const running = { status: 2, stepCount: 1, lastUserInputStepIndex: 0, summary: '列表名称' }
  assert.equal(bridge.update({ main: running })[0].title, '列表名称')
  const done = { ...running, status: 1, stepCount: 2, latestExecutorTerminationReason: 4 }
  bridge.update({ main: done })
  calls[1]({ trajectory: { cascadeId: 'main', steps: [input, response('a', 100n, 55n)] } })
  await settle()
  calls[0]({ trajectory: { cascadeId: 'main', steps: [input, response('a', 1n, 2n)] } })
  await settle()
  const [row] = bridge.rows()
  assert.equal(row.turnEnd.seq, 1)
  assert.deepEqual(structuredClone(row.closureCompanion.tokenUsage),
    { total: 155, turn: 155, scope: 'conversation', baseline: false })
  assert.equal(bridge.rows()[0].closureCompanion.tokenUsage.total, 155)
  assert.equal(calls.length, 2)
})

test('Antigravity retries missing final counters and rejects mismatched trajectories', async t => {
  let now = 1000, calls = 0
  const bridge = fixture({ main: { status: 1, stepCount: 2, latestExecutorTerminationReason: 4 } }, undefined, {
    focused: 'main', clock: { now: () => now },
    async getCascadeTrajectory() {
      calls++
      return { trajectory: { cascadeId: calls === 1 ? 'another' : 'main',
        steps: [input, response('reply', calls === 2 ? -2 : 17, 3)] } }
    },
  })
  t.after(bridge.stop)
  await settle()
  for (const wait of [1000, 2000]) {
    assert.equal(bridge.rows()[0].closureCompanion.tokenUsage, null)
    now += wait
    bridge.rows()
    await settle()
  }
  assert.equal(bridge.rows()[0].closureCompanion.tokenUsage.total, 20)
})

test('Antigravity CDP follows local turns and classifies terminal state once', t => {
  const completed = { status: 1, latestExecutorTerminationReason: 4 }
  const running = { status: 2, notFullyIdle: true, title: '布局任务', summary: 'private chat body' }
  const summaries = { old: completed }
  const bridge = fixture(summaries)
  t.after(bridge.stop)

  let rows = bridge.update({ ...summaries, task: running, child: {
    ...running, trajectoryMetadata: { parentConversationId: 'task' },
  } })
  assert.deepEqual(Array.from(rows, row => row.id), ['task'])
  assert.equal(rows[0].title, '布局任务')
  assert.equal(rows[0].turnStartSeq, 1)
  assert.equal(rows[0].work.active, true)
  assert.doesNotMatch(JSON.stringify(rows), /private chat body/)

  rows = bridge.update({ ...summaries, task: { ...completed, notFullyIdle: true } })
  assert.equal(rows[0].work.active, true)
  assert.equal(rows[0].turnEnd.seq, 0)

  rows = bridge.update({ ...summaries, task: completed })
  assert.deepEqual(rows[0].turnEnd, { seq: 1, kind: 'completed' })
  assert.equal(bridge.update({ ...summaries, task: { ...completed } })[0].turnEnd.seq, 1)

  bridge.update({ ...summaries, task: running })
  rows = bridge.update({ ...summaries, task: { status: 3, latestExecutorTerminationReason: 2 } })
  assert.equal(rows[0].work.active, true)
  rows = bridge.update({ ...summaries, task: { status: 1, latestExecutorTerminationReason: 4 } })
  assert.deepEqual(rows[0].turnEnd, { seq: 2, kind: 'interrupted' })

  bridge.update({ ...summaries, task: running })
  rows = bridge.update({ ...summaries, task: { status: 1, latestExecutorTerminationReason: 1 } })
  assert.equal(rows[0].turnEnd.seq, 3)
  assert.equal(rows[0].turnEnd.kind, 'error')
  assert.equal(rows[0].errors.count, 1)
  assert.equal(rows[0].turnStartSeq, 3)
  bridge.stop()
  assert.equal(bridge.listeners.size, 0)
})

test('attaching during a task seeds work without reporting a new start', t => {
  const running = { status: 2, notFullyIdle: true }
  const bridge = fixture({ prior: running })
  t.after(bridge.stop)
  const [prior] = bridge.update({ prior: running })
  assert.equal(prior.turnStartSeq, 0)
  assert.equal(prior.work.active, true)
  assert.equal(bridge.update({}).length, 0)
})

test('Antigravity waiting steps stay active until resolved and do not replay input on attachment', t => {
  const blocked = { status: 1, waitingSteps: [{ stepIndex: 1, step: { prompt: 'private question' } }] }
  const running = { status: 2, waitingSteps: [] }
  const done = { status: 1, latestExecutorTerminationReason: 4, waitingSteps: [] }
  const bridge = fixture({ main: blocked })
  t.after(bridge.stop)
  const [initial] = bridge.rows()
  assert.equal(initial.waiting, true)
  assert.equal(initial.work.active, true)
  assert.equal(initial.userInput.seq, 0)
  assert.doesNotMatch(JSON.stringify(initial), /private question/)
  const [resumed] = bridge.update({ main: running })
  assert.equal(resumed.waiting, false)
  assert.equal(resumed.turnStartSeq, 0)
  const [pending] = bridge.update({ main: blocked })
  assert.equal(pending.waiting, true)
  assert.equal(pending.userInput.scene, 'question')
  assert.equal(pending.turnEnd.seq, 0)
  assert.equal(bridge.update({ main: { ...blocked } })[0].userInput.seq, pending.userInput.seq)
  const [ended] = bridge.update({ main: done })
  assert.equal(ended.waiting, false)
  assert.equal(ended.turnEnd.seq, 1)
  assert.equal(bridge.update({ main: running })[0].waiting, false)
})

test('a tracked Antigravity task leaves the snapshot as soon as it becomes ineligible', t => {
  const bridge = fixture({})
  t.after(bridge.stop)
  const running = { status: 2 }
  const done = { status: 1, latestExecutorTerminationReason: 4 }
  for (const excluded of [
    { trajectoryMetadata: { sourceMetadata: { hideFromConversationList: true } } },
    { trajectoryMetadata: { parentConversationId: 'parent' } },
    { trajectoryMetadata: { isBattleModeFork: true } },
    { trajectoryType: 22 },
    { trajectoryType: 23 },
  ]) {
    bridge.update({ other: running, task: running })
    const rows = bridge.update({ other: running, task: { ...running, ...excluded } })
    assert.deepEqual(Array.from(rows, row => row.id), ['other'])
    assert.equal(rows[0].work.active, true)

    const visible = bridge.update({ other: running, task: running }).find(row => row.id === 'task')
    assert.equal(visible.work.active, true)
    assert.equal(visible.turnStartSeq, 0)
    assert.equal(bridge.update({ other: running, task: done }).find(row => row.id === 'task').turnEnd.seq, 1)
    bridge.update({ other: running })
  }
})

test('attaching replaces a legacy observer and reconnecting reuses the current observer', t => {
  let disposals = 0
  const legacy = { snapshot: () => ({ instance: 'legacy' }), dispose: () => { disposals++ } }
  const bridge = fixture({}, legacy)
  t.after(bridge.stop)
  assert.equal(disposals, 1)
  assert.notEqual(bridge.initialSnapshot.instance, 'legacy')
  bridge.update({ chat: { status: 2 } })
  const reconnected = bridge.install()
  assert.equal(reconnected.instance, bridge.initialSnapshot.instance)
  assert.equal(reconnected.conversations[0].turnStartSeq, 1)
  assert.equal(bridge.listeners.size, 1)
})
