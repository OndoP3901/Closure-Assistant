const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')
const { createLinkedState } = require('../../shared/companion/linked-state.cjs')

const source = fs.readFileSync(path.resolve(__dirname, '../../shared/companion/antigravity-tasks.js'), 'utf8')

function fixture(initial, existing) {
  let slice = { hasLoadedInitialSummaries: true, summaries: initial }
  const listeners = new Set()
  const store = {
    getState: () => ({ trajectorySummaries: slice }),
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  }
  const shell = { '__reactFiber$test': { memoizedProps: { value: { store } } } }
  const browser = { document: { querySelector: () => shell }, createLinkedState, crypto, setInterval, clearInterval }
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
    listeners,
    initialSnapshot, install,
  }
}

test('Antigravity CDP follows local turns and classifies terminal state once', t => {
  const completed = { status: 1, latestExecutorTerminationReason: 4 }
  const running = { status: 2, notFullyIdle: true, summary: 'private chat body' }
  const summaries = { old: completed }
  const bridge = fixture(summaries)
  t.after(bridge.stop)

  let rows = bridge.update({ ...summaries, task: running, child: {
    ...running, trajectoryMetadata: { parentConversationId: 'task' },
  } })
  assert.deepEqual(Array.from(rows, row => row.id), ['task'])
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
