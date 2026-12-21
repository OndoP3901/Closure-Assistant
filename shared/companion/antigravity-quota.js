(() => {
  const unavailable = { quota: [], accountStatus: 'unavailable' }
  const models = [...document.querySelectorAll(':is(.agy-shell, .agy-inset-shell) [data-testid="model-selector-trigger"]')]
  const visible = models.filter(node => node.getClientRects().length)
  const trigger = visible.find(node => !node.closest('[data-pane-unfocused]')) ?? visible[0]
  if (!trigger) return unavailable

  // Antigravity 2.42 renders the selected model's own quotaInfo. The DOM may
  // still point to the previous React tree after a model switch.
  const key = Object.keys(trigger).find(name => name.startsWith('__reactFiber$'))
  let fiber = key && trigger[key]
  if (!fiber) return unavailable
  let root = fiber
  while (root.return) root = root.return
  if (fiber.alternate && root.alternate && root.stateNode?.current === root.alternate) {
    fiber = fiber.alternate
  }
  for (let node = fiber; node; node = node.return) {
    for (let context = node.dependencies?.firstContext; context; context = context.next) {
      const value = context.memoizedValue
      if (!Array.isArray(value?.modelOptions) || !Object.hasOwn(value, 'selectedModel')) continue
      const info = value.selectedModel?.quotaInfo
      const fraction = info?.remainingFraction
      if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1) return unavailable
      const quota = { remaining: fraction * 100 }
      // Protobuf seconds are BigInt. A deadline alone does not identify a quota period.
      const resetsAt = Number(info.resetTime?.seconds) * 1000
      if (Number.isSafeInteger(resetsAt) && resetsAt > Date.now() && resetsAt <= 8.64e15) {
        quota.resetsAt = resetsAt
      }
      return { quota: [quota], accountStatus: 'ready' }
    }
  }
  return unavailable
})()
