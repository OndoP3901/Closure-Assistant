// Executed only in the installed WorkBuddy main renderer. No UI changes.
(() => {
  const existing = window.__closureCompanionBridge
  if (existing?.version === 5 && existing.billingVersion === 1) return true
  window.__closureCompanionBridge?.dispose()
  const wb = window.wb
  if (!wb?.conversations?.on || !wb?.on) return false
  const sessions = new Map(), tools = new Set(), questions = new Set(), modes = new Map(), disposers = []
  let events = [], changedDuringList
  let sequence = 0, stopped = false, accountRevision = 0, leaseAt = Date.now()
  let billing = { status: 'checking' }, nextBillingAt = 0, billingPending = false
  async function readBilling() {
    const value = await wb.account.billing()
    if (value?.unlimited === true) return { status: 'ready', unlimited: true }
    const amount = value?.creditsLeft
    if (typeof amount === 'number' || typeof amount === 'string') {
      const balance = String(amount).trim()
      if (/^-?\d+(?:\.\d+)?$/.test(balance) && balance.length < 64 && Number.isFinite(Number(balance))) {
        return { status: 'ready', balance }
      }
    }
    const status = await wb.account.status()
    return { status: status === 'unauthenticated' ? 'signed-out' : 'unavailable' }
  }
  async function refreshBilling() {
    if (billingPending || Date.now() < nextBillingAt) return
    billingPending = true
    const revision = accountRevision
    nextBillingAt = Date.now() + 60000
    let timer
    try {
      const timeout = new Promise(resolve => { timer = setTimeout(() => resolve({ status: 'unavailable' }), 15000) })
      const result = await Promise.race([readBilling(), timeout])
      if (!stopped && revision === accountRevision) billing = result
    } catch {
      if (!stopped && revision === accountRevision) billing = { status: 'unavailable' }
    } finally {
      clearTimeout(timer)
      billingPending = false
      if (billing.status === 'unavailable') nextBillingAt = Math.min(nextBillingAt, Date.now() + 5000)
    }
  }
  const instance = crypto.randomUUID()
  const active = state => ['planning', 'working', 'pending'].includes(state)
  const usageJobs = new Map(), lastRequest = new Map()
  let readingUsage = 0
  const tokens = n => Number.isSafeInteger(n) && n >= 0

  // WorkBuddy 5.13 reports the context size in usage_update.used and
  // usage.totalTokens. Only the request details include generated tokens.
  function requestTokens(request) {
    const details = request.usage?.details
    const input = details?.promptTokens, output = details?.completionTokens
    if (tokens(input) && tokens(output) && tokens(input + output)) return input + output
  }

  async function readUsage(id, job, attempt) {
    const current = () => !stopped && usageJobs.get(id) === job && job.attempt === attempt
    const chat = await wb.conversations.get(id)
    const seen = new Set()
    let query = { resultScope: 'page' }, latest, total = 0
    // Request pages are oldest-first within each page, newest page first.
    // Keep only counts, never prompts, replies or tool data in the bridge.
    for (let page = 0; current() && page < 32; page++) {
      const result = await chat.requests(query)
      if (!current() || !result?.items?.length || result.historyCursorPaused) break
      const items = result.items
      if (!latest) {
        const last = items.at(-1)
        const turn = requestTokens(last)
        if (!last.id || last.id === job.previous || turn == null ||
            !['completed', 'failed', 'cancelled', 'terminated', 'error', 'interrupted'].includes(last.state)) return
        latest = { id: last.id, turn, state: last.state }
      }
      const before = seen.size
      for (const item of items) {
        if (!item.id) return latest
        if (seen.has(item.id)) continue
        seen.add(item.id)
        const count = requestTokens(item)
        if (count == null || !tokens(total + count)) return latest
        total += count
      }
      if (!result.hasOlder) {
        if (result.total > seen.size) return latest
        return { ...latest, total }
      }
      if (seen.size === before) break
      query = result.nextPageCursor != null
        ? { resultScope: 'page', pageCursor: result.nextPageCursor }
        : { resultScope: 'page', beforeRequestId: items[0].id }
    }
    return latest
  }

  function pumpUsage() {
    if (stopped) return
    for (const [id, job] of usageJobs) {
      if (readingUsage >= 2) break
      if (job.due > Date.now()) continue
      job.due = Infinity
      readingUsage++
      let timer
      const timeout = new Promise(resolve => { timer = setTimeout(resolve, 10000) })
      Promise.race([readUsage(id, job, job.attempt), timeout]).catch(() => {}).then(result => {
        clearTimeout(timer)
        readingUsage--
        if (stopped || usageJobs.get(id) !== job) return
        const row = sessions.get(id)
        if (result) {
          lastRequest.set(id, result.id)
          row.usage = { total: result.total, turn: result.turn, baseline: job.baseline }
          row.endKind = result.state === 'completed' ? 'completed' :
            ['failed', 'error'].includes(result.state) ? 'error' : 'interrupted'
        }
        // The idle notification can precede the final request write.
        if (result || ++job.attempt >= 4) usageJobs.delete(id)
        else job.due = Date.now() + 500 * 2 ** job.attempt
        pumpUsage()
      })
    }
  }
  const emit = (id, kind, data = {}) => {
    const current = sessions.get(id)
    if (stopped || !current) return
    if (kind === 'mode') {
      const previous = modes.get(id)
      if (previous?.mode === data.mode && Date.now() - previous.at < 700) return
      modes.set(id, { mode: data.mode, at: Date.now() })
    }
    const at = Date.now()
    if (kind === 'end') nextBillingAt = 0
    current.lastActivityAt = at
    events.push({ seq: ++sequence, id, kind, data, at })
    if (events.length > 1200) events.splice(0, events.length - 1200)
  }
  function forget(id) {
    if (!sessions.delete(id)) return
    usageJobs.delete(id)
    lastRequest.delete(id)
    modes.delete(id)
    for (const keys of [tools, questions]) {
      for (const key of keys) if (key.startsWith(id + ':')) keys.delete(key)
    }
    events = events.filter(event => event.id !== id)
  }
  function info(value, initial = false, canAdd = true) {
    if (typeof value?.id !== 'string' || !value.id) return false
    if (value.visibility === 'hidden' || value.parentConversationId || value.origin === 'subagent' ||
        (value.transport && value.transport !== 'local')) {
      forget(value.id)
      return true
    }
    const state = value.state
    const previous = sessions.get(value.id)
    if (typeof state !== 'string' || (!previous && !canAdd)) return false
    const title = typeof value.title === 'string' ? value.title.slice(0, 100) : previous?.title
    const row = { ...previous, id: value.id, state, title, lastActivityAt: value.lastActivityAt ?? previous?.lastActivityAt ?? value.updatedAt ?? 0 }
    sessions.set(value.id, row)
    if (active(state)) {
      usageJobs.delete(value.id)
      delete row.endKind
      if (row.usage) row.usage = { total: row.usage.total }
    } else if (typeof wb.conversations.get === 'function' && (!previous || active(previous.state))) {
      usageJobs.set(value.id, { due: 0, attempt: 0, baseline: !previous, previous: lastRequest.get(value.id) })
      pumpUsage()
    }
    if (initial || previous?.state === state) return true
    if (active(state) && !active(previous?.state)) emit(value.id, 'start')
    else if (previous && active(previous.state) && !active(state)) emit(value.id, 'end', {
      kind: ['error', 'failed'].includes(state) ? 'error' : state === 'terminated' ? 'interrupted' : 'completed',
    })
    return true
  }
  function changeInfo(value, canAdd = false) {
    if (info(value, false, canAdd)) changedDuringList?.add(value.id)
  }
  function chunk(id, requestId, messageId, value) {
    if (!sessions.has(id) || !value || typeof value !== 'object') return
    const type = value.sessionUpdate || value.type
    if (type === 'agent_message_chunk') emit(id, 'mode', { mode: 'outputting' })
    else if (type === 'agent_thought_chunk') emit(id, 'mode', { mode: 'thinking' })
    if (type === 'tool_call' || type === 'tool_call_update') {
      const key = `${id}:${value.toolCallId || messageId}`
      const status = String(value.status || '').toLowerCase()
      if (type === 'tool_call' && !tools.has(key)) emit(id, 'mode', { mode: 'thinking' })
      if (['completed', 'success', 'succeeded', 'done', 'failed', 'error', 'failure'].includes(status) && !tools.has(key)) {
        tools.add(key)
        emit(id, 'tool', { failed: ['failed', 'error', 'failure'].includes(status) })
      }
      const name = value._meta?.['codebuddy.ai/toolName'] || value.name || value.title || ''
      if (/^(?:AskUserQuestion|ask_user_question|ask_user|request_user_input)$/i.test(name) || questions.has(key)) {
        if (!questions.has(key) && !tools.has(key)) { questions.add(key); emit(id, 'question') }
        else if (questions.has(key) && tools.has(key)) { questions.delete(key); emit(id, 'answer') }
      }
      if (tools.size > 1500) tools.delete(tools.values().next().value)
    }
  }
  disposers.push(wb.conversations.on('requestUpdated', chunk))
  disposers.push(wb.on('wb:conversation:permission', value => {
    if (!sessions.has(value.conversationId) || value.permission?.category !== 'question' || !value.permission.id) return
    const key = `${value.conversationId}:${value.permission.id}`
    if (!questions.has(key)) { questions.add(key); emit(value.conversationId, 'question') }
  }))
  disposers.push(wb.on('wb.account.changed', () => {
    accountRevision++
    for (const id of sessions.keys()) {
      changedDuringList?.add(id)
      forget(id)
    }
    billing = { status: 'checking' }
    nextBillingAt = 0
  }))
  disposers.push(wb.on('wb:conversation:stateChange', value => {
    changeInfo({ id: value.conversationId, state: value.to })
  }))
  disposers.push(wb.on('wb:conversation:infoChange', value => changeInfo(value.info)))
  disposers.push(wb.on('wb:conversations:listChanged', value => {
    for (const v of value.added || []) changeInfo(v, true)
    for (const v of value.updated || []) changeInfo(v, true)
    for (const v of value.deleted || []) {
      const id = typeof v === 'string' ? v : v.id
      changedDuringList?.add(id)
      forget(id)
    }
  }))
  disposers.push(wb.on('wb:conversations:listProgress', value => {
    if (value.space === 'local') {
      for (const v of value.list?.items || []) if (!changedDuringList?.has(v.id)) info(v)
    }
  }))
  // Acquire the native collection feed, including tasks outside the selected chat.
  disposers.push(wb.conversations.onConversationChanged('*', () => {}))
  async function refresh(initial = false) {
    if (changedDuringList || stopped) return
    changedDuringList = new Set()
    const revision = accountRevision
    try {
      const list = await wb.conversations.listScope('local', { page: 1, size: 100 })
      if (!stopped && revision === accountRevision) {
        for (const value of list?.items || []) if (!changedDuringList.has(value.id)) info(value, initial)
      }
    } catch { /* A disconnected host will be retried. */ }
    finally { changedDuringList = undefined }
  }
  const timer = setInterval(() => {
    if (Date.now() - leaseAt > 18000) window.__closureCompanionBridge?.dispose()
    else void refresh()
  }, 10000)
  void refresh(true)
  window.__closureCompanionBridge = {
    version: 5, billingVersion: 1,
    snapshot() {
      leaseAt = Date.now()
      void refreshBilling()
      pumpUsage()
      return { instance, sequence, accountRevision, billing, sessions: [...sessions.values()], events: events.slice() }
    },
    dispose() {
      stopped = true; clearInterval(timer)
      for (const off of disposers) if (typeof off === 'function') off()
      delete window.__closureCompanionBridge
    },
  }
  return true
})()
