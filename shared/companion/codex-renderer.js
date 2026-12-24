(() => {
  if (window !== window.top || location.protocol !== 'app:' || location.hostname !== '-' ||
      location.pathname !== '/index.html' || typeof window.electronBridge?.sendMessageFromView !== 'function') return false
  if (window.__closureCodexObserver?.version === 3) return true
  window.__closureCodexObserver?.dispose()

  const instance = crypto.randomUUID()
  const events = []
  const requests = new Map()
  const questions = new Map()
  const progress = new Map()
  const titles = new Map()
  let sequence = 0
  let lease = Date.now()
  let nextQuota = 0
  let quota
  let seeded = false
  let accountGeneration = 0
  let legacyUnavailable = false

  function record(thread, kind, fields = {}) {
    if (typeof thread !== 'string' || !/^[\w-]{1,128}$/.test(thread)) return
    if (typeof fields.title === 'string') {
      titles.set(thread, fields.title)
      if (titles.size > 250) titles.delete(titles.keys().next().value)
    }
    const at = Date.now()
    if (kind === 'output' || kind === 'progress') {
      const previous = progress.get(thread)
      if (previous?.kind === kind && at - previous.at < 150) return
      progress.delete(thread)
      progress.set(thread, { kind, at })
      if (progress.size > 250) progress.delete(progress.keys().next().value)
    } else progress.delete(thread)
    if (kind === 'start' && titles.has(thread)) fields.title = titles.get(thread)
    events.push({ sequence: ++sequence, at, thread, kind, ...fields })
    if (events.length > 1500) events.shift()
  }

  function request(method, params, accept, fail) {
    const id = crypto.randomUUID()
    const expire = setTimeout(() => {
      if (requests.delete(id)) fail?.()
    }, 8000)
    requests.set(id, message => {
      clearTimeout(expire)
      if (message?.result) accept(message.result)
      else fail?.()
    })
    Promise.resolve().then(() => window.electronBridge.sendMessageFromView({
      type: 'mcp-request', hostId: 'local', request: { id, method, params },
    })).catch(error => {
      if (/mcp-request.*not implemented/i.test(String(error))) legacyUnavailable = true
      clearTimeout(expire)
      if (requests.delete(id)) fail?.()
    })
  }

  const includesSubagent = source => source && typeof source === 'object' &&
    Object.keys(source).some(key => /^sub.?agent$/i.test(key))
  function threadInfo(thread, baseline = false) {
    if (!thread) return
    record(thread.id, 'thread', {
      hidden: !!includesSubagent(thread.source),
      title: !includesSubagent(thread.source) && typeof thread.name === 'string' ? thread.name.slice(0, 100) : undefined,
      active: baseline && thread.status?.type === 'active',
    })
  }

  function readQuota() {
    nextQuota = Date.now() + 60000
    const generation = accountGeneration
    request('account/rateLimits/read', { excludeResetCreditDetails: true }, result => {
      if (generation === accountGeneration) updateQuota(result)
    }, () => {
      if (generation === accountGeneration) nextQuota = Math.min(nextQuota, Date.now() + 5000)
    })
  }

  function updateQuota(result) {
    const source = result?.rateLimitsByLimitId?.codex ?? result?.rateLimits
    if (!source || (source.limitId && source.limitId !== 'codex')) return
    if (!source.primary && !source.secondary && !source.credits) return
    const window = value => value && ({
      usedPercent: value.usedPercent, windowDurationMins: value.windowDurationMins, resetsAt: value.resetsAt,
    })
    const credits = source.credits
    const balance = typeof credits?.balance === 'string' && /^\d{1,24}(?:\.\d{1,12})?$/.test(credits.balance)
      ? credits.balance : null
    quota = {
      rateLimits: {
        primary: window(source.primary) ?? quota?.rateLimits.primary,
        secondary: window(source.secondary) ?? quota?.rateLimits.secondary,
        credits: credits ? { balance, unlimited: credits.unlimited === true } : quota?.rateLimits.credits,
      },
    }
  }

  const statusNames = new Set(['completed', 'failed', 'declined', 'cancelled', 'canceled', 'interrupted'])
  const tools = new Set(['commandExecution', 'fileChange', 'mcpToolCall'])
  function safeError(error) {
    if (!error || typeof error !== 'object') return null
    const info = error.codexErrorInfo
    const types = [
      'contextWindowExceeded', 'usageLimitExceeded', 'serverOverloaded', 'unauthorized', 'badRequest',
      'internalServerError', 'sandboxError', 'httpConnectionFailed', 'responseStreamConnectionFailed',
      'responseStreamDisconnected', 'responseTooManyFailedAttempts', 'policyCapacityUnavailable',
    ]
    const type = typeof info === 'string' ? info : Object.keys(info ?? {})[0]
    const message = typeof error.message === 'string' ? error.message.slice(0, 1024) : ''
    const messageStatus = message.match(/\b(?:HTTP(?:\/\d(?:\.\d)?)?|(?:status(?: code)?|response code))\s*[:=]?\s*([45]\d{2})\b/i)
    const httpStatus = info?.[type]?.httpStatusCode ?? error.httpStatusCode ?? error.statusCode ?? Number(messageStatus?.[1])
    return {
      ...(types.includes(type) ? { codexErrorInfo: type } : {}),
      ...(Number.isInteger(httpStatus) && httpStatus >= 400 && httpStatus <= 599 ? { statusCode: httpStatus } : {}),
    }
  }

  function item(id, turn, value, completed) {
    if (!value) return
    if (value.type === 'agentMessage' || value.type === 'reasoning') {
      record(id, value.type === 'agentMessage' ? 'output' : 'progress', { turn })
    } else if (tools.has(value.type)) {
      if (!completed) {
        record(id, 'progress', { turn })
        return
      }
      record(id, 'tool', {
        turn, item: value.id, tool: value.type,
        status: statusNames.has(value.status) ? value.status : undefined,
        exitCode: Number.isSafeInteger(value.exitCode) ? value.exitCode : undefined,
        failed: value.result?.isError === true || value.result?.is_error === true,
      })
    }
  }

  function receive(event) {
    if (event.source !== window || event.origin !== location.origin) return
    const data = event.data
    if (data?.hostId !== 'local') return
    if (data.type === 'mcp-response') {
      const accept = requests.get(data.message?.id)
      if (accept) {
        requests.delete(data.message.id)
        accept(data.message)
      }
      return
    }
    if (data.type === 'mcp-request' && data.request?.method === 'item/tool/requestUserInput') {
      const { threadId, turnId } = data.request.params ?? {}
      questions.set(data.request.id, { threadId, turnId })
      if (questions.size > 100) questions.delete(questions.keys().next().value)
      record(threadId, 'question', { turn: turnId, item: data.request.id })
      return
    }
    if (data.type !== 'mcp-notification' || !data.params) return
    const { threadId: id, turnId: turn } = data.params
    switch (data.method) {
      case 'account/rateLimits/updated': updateQuota(data.params); break
      case 'account/updated':
      case 'account/login/completed':
        titles.clear()
        accountGeneration++
        quota = undefined
        nextQuota = 0
        break
      case 'thread/started': threadInfo(data.params.thread); break
      case 'thread/name/updated':
        if (typeof data.params.threadName === 'string') record(id, 'title', { title: data.params.threadName.slice(0, 100) })
        break
      case 'turn/started': record(id, 'start', { turn: data.params.turn?.id }); break
      case 'turn/completed': {
        const value = data.params.turn
        if (value && statusNames.has(value.status)) {
          record(id, 'end', { turn: value.id, status: value.status, error: safeError(value.error) })
        }
        break
      }
      case 'thread/tokenUsage/updated': {
        const usage = data.params.tokenUsage
        if (Number.isSafeInteger(usage?.total?.totalTokens) && usage.total.totalTokens >= 0) {
          record(id, 'usage', { turn, total: usage.total.totalTokens, last: usage.last?.totalTokens })
        }
        break
      }
      case 'item/agentMessage/delta': record(id, 'output', { turn }); break
      case 'item/reasoning/textDelta':
      case 'item/reasoning/summaryTextDelta':
      case 'item/plan/delta': record(id, 'progress', { turn }); break
      case 'item/started': item(id, turn, data.params.item, false); break
      case 'item/completed': item(id, turn, data.params.item, true); break
      case 'serverRequest/resolved': {
        const question = questions.get(data.params.requestId)
        if (question) {
          questions.delete(data.params.requestId)
          record(question.threadId, 'answer', { turn: question.turnId })
        }
        break
      }
    }
  }

  window.addEventListener('message', receive)
  const timer = setInterval(() => {
    if (Date.now() - lease > 15000) window.__closureCodexObserver?.dispose()
  }, 5000)
  window.__closureCodexObserver = {
    version: 3,
    snapshot(generation, after, official) {
      lease = Date.now()
      if (!seeded && !legacyUnavailable) {
        seeded = true
        request('thread/list', { limit: 100, archived: false }, result => {
          for (const thread of Array.isArray(result.data) ? result.data.slice(0, 100) : []) threadInfo(thread, true)
        }, () => { seeded = false })
      }
      if (official && !legacyUnavailable && lease >= nextQuota) readQuota()
      return {
        instance,
        accountGeneration,
        needsLocalQuota: official && legacyUnavailable,
        events: generation === instance ? events.filter(event => event.sequence > after) : events,
        quota: official ? quota : undefined,
      }
    },
    dispose() {
      clearInterval(timer)
      window.removeEventListener('message', receive)
      requests.clear()
      delete window.__closureCodexObserver
    },
  }
  return true
})()
