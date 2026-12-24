const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createDailyUsage } = require('../../shared/companion/upstream/assets/src/ui/daily-usage.js')

function cache() {
  let value
  return { getItem: () => value, setItem: (_, data) => { value = data } }
}
const conversation = (id, total, turn) => ({ id, title: 'private title', tokenUsage: { total, turn } })
const client = (host, tasks, instance = 'renderer') => ({ host, tasks, instance, connected: true })

test('WorkBuddy history arriving after connection is a baseline, not new consumption', () => {
  const observe = createDailyUsage(cache())
  const poll = tasks => observe([client('workbuddy', tasks)])
  assert.equal(poll([]), null)
  const history = conversation('a', 36958, 36958)
  history.tokenUsage.baseline = true
  assert.equal(poll([history]), 0)
  assert.equal(poll([conversation('a', 37000, 42)]), 42)
  assert.equal(poll([conversation('a', 37000, 42)]), 42)
})

test('daily monitor counts deltas for concurrent conversations and only includes online clients', () => {
  const storage = cache()
  const observe = createDailyUsage(storage)
  const codex = (a, b) => client('codex', [conversation('thread-a', a, 10), conversation('thread-b', b, 12)])
  const dsh = n => client('dsh', [conversation('session-a', n)])
  assert.equal(observe([codex(100, 200), dsh(400)]), 0)
  assert.equal(observe([codex(110, 216), dsh(404)]), 30)
  assert.equal(observe([codex(110, 216), { ...dsh(999), connected: false }]), 26)
  assert.equal(observe([codex(110, 216)]), 26)
  assert.equal(observe([]), null)
  assert.equal(observe([dsh(999)]), 4)
  assert.equal(createDailyUsage(storage)([codex(200, 300), dsh(999)]), 30)
  assert.doesNotMatch(storage.getItem(), /thread|session|renderer|private/)
})

test('reconnection, resets, new turns, and a local date change do not import historical usage', () => {
  const observe = createDailyUsage(cache())
  const day = new Date(2026, 11, 23, 23, 59)
  const sample = (n, instance = 'one', date = day) =>
    observe([client('codex', [conversation('thread', n, 3)], instance)], date)
  assert.equal(observe([client('codex', [], 'one')], day), null)
  assert.equal(sample(300), 3)
  assert.equal(sample(300), 3)
  assert.equal(observe([{ host: 'codex', connected: false }], day), null)
  assert.equal(sample(310), 13)
  assert.equal(sample(0), 13)
  assert.equal(sample(12), 25)
  assert.equal(sample(800, 'two'), 25)
  assert.equal(sample(801, 'two'), 26)
  assert.equal(sample(805, 'two', new Date(2026, 11, 24)), 0)
})
