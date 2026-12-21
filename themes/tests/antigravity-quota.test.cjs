const assert = require('node:assert/strict')
const fs = require('node:fs')
const test = require('node:test')
const vm = require('node:vm')

const source = fs.readFileSync(require.resolve('../../shared/companion/antigravity-quota.js'), 'utf8')
const unavailable = { quota: [], accountStatus: 'unavailable' }
const model = quotaInfo => ({ label: 'Gemini Hydrogen (High)', quotaInfo })
const ready = quota => ({ quota: [quota], accountStatus: 'ready' })

function selector(selectedModel, { visible = true, focused = true } = {}) {
  const value = { modelOptions: [model({ remainingFraction: 1 })], selectedModel }
  return {
    getClientRects: () => visible ? [{}] : [],
    closest: () => focused ? null : {},
    __reactFiber$test: { return: { dependencies: { firstContext: {
      memoizedValue: {}, next: { memoizedValue: value },
    } } } },
  }
}

function read(...nodes) {
  const document = { querySelectorAll: () => nodes }
  return structuredClone(vm.runInNewContext(source, { document }))
}

test('Antigravity 2.42 reads the focused selector and serializes only the percentage and local reset timestamp', () => {
  const seconds = 4102444800n
  const selected = model({ remainingFraction: 0.625, resetTime: { seconds, nanos: 0 } })
  assert.deepEqual(read(
    selector(model({ remainingFraction: 0.1 }), { visible: false }),
    selector(model({ remainingFraction: 0.2 }), { focused: false }),
    selector(selected),
  ), ready({ remaining: 62.5, resetsAt: 4102444800000 }))
})

test('zero and full quota are valid, absent or expired reset times never imply a period', () => {
  assert.deepEqual(read(selector(model({ remainingFraction: 0 }))), ready({ remaining: 0 }))
  assert.deepEqual(read(selector(model({ remainingFraction: 1, resetTime: { seconds: 1n } }))), ready({ remaining: 100 }))
})

test('the committed React tree replaces the old model after a switch', () => {
  const trigger = selector(model({ remainingFraction: 0.1 }))
  const next = selector(model({ remainingFraction: 0.75 })).__reactFiber$test
  const old = trigger.__reactFiber$test
  old.alternate = next
  old.return.alternate = next.return
  old.return.stateNode = { current: next.return }
  assert.deepEqual(read(trigger), ready({ remaining: 75 }))
})

test('missing or invalid selected quota never borrows another model’s balance', () => {
  assert.deepEqual(read(), unavailable)
  assert.deepEqual(read(selector(null)), unavailable)
  assert.deepEqual(read(selector(model(undefined))), unavailable)
  for (const remainingFraction of [undefined, null, '0.5', -1, 1.1, Infinity, NaN]) {
    assert.deepEqual(read(selector(model({ remainingFraction }))), unavailable)
  }
})
