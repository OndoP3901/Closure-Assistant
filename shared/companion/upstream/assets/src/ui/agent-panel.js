import { createPanelShell, logo, path, positionBesidePet } from './panel-shell.js'

const icons = {
  spark:path('<path d="m10 3 2.2 6.8L19 12l-6.8 2.2L10 21l-2.2-6.8L1 12l6.8-2.2ZM19 2v5m-2.5-2.5h5"/>'),
  output:path('<path stroke-width="3" d="M3 9v6m6-11v16m6-13v10m6-8v6"/>'),
  idle:path('<circle cx="12" cy="12" r="7" stroke-width="2.5"/>'),
  ask:path('<path d="M5 3h14a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-7l-5 4v-4H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z"/><path d="M10 8a2 2 0 1 1 3 2l-1 1m0 3h.01"/>'),
  calendar:path('<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v5m10-5v5M3 11h18m-13 4h3"/>'),
  clock:path('<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>')
}

const states = {
  thinking: ['思考中', 'spark', '#b4a0ff'],
  outputting: ['输出中', 'output', '#54e6bc'],
  waiting: ['等待回答', 'ask', '#ffc26e'],
  completed: ['已完成', 'idle', '#54e6bc'],
  interrupted: ['已中断', 'idle', '#ffc26e'],
  error: ['任务失败', 'idle', '#ff849d'],
  idle: ['空闲', 'idle'],
  unavailable: ['状态暂不可用', 'idle'],
  disabled: ['未开启联动', 'idle'],
  offline: ['未连接', 'idle'],
}

function add(parent, tag, className, text) {
  const el = document.createElement(tag)
  if (className) el.className = className
  if (text != null) el.textContent = text
  parent.append(el)
  return el
}

function period(minutes) {
  if (!minutes) return '当前模型'
  if (minutes % 1440 === 0) return minutes / 1440 + ' 天'
  if (minutes % 60 === 0) return minutes / 60 + ' 小时'
  return minutes + ' 分钟'
}

function resetText(at, countdown, now) {
  if (at <= now) return '等待额度刷新'
  const pad = n => String(n).padStart(2, '0')
  if (!countdown) {
    const date = new Date(at)
    return (date.getMonth() + 1) + '/' + date.getDate() + ' ' +
      pad(date.getHours()) + ':' + pad(date.getMinutes()) + ' 重置'
  }
  const seconds = Math.ceil((at - now) / 1000)
  const days = Math.floor(seconds / 86400)
  return (days ? days + ' 天 ' : '') + pad(Math.floor(seconds / 3600) % 24) + ':' +
    pad(Math.floor(seconds / 60) % 60) + ':' + pad(seconds % 60) + ' 后重置'
}

function wallets(column, agent) {
  const groups = new Map()
  for (const [source, label] of [[agent.wallets, '充值'], [agent.bonusWallets, '赠送']]) {
    for (const { currency, balance } of source || []) {
      if (!groups.has(currency)) groups.set(currency, [])
      groups.get(currency).push([label, Number(balance)])
    }
  }
  for (const [currency, entries] of groups) {
    const amount = n => (currency === 'CNY' ? '¥ ' : currency + ' ') +
      n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 6 })
    const box = add(column, 'div', 'amount')
    add(box, 'span', '', '钱包余额')
    add(box, 'strong', '', amount(entries.reduce((sum, [, n]) => sum + n, 0)))
    add(box, 'span', '', entries.map(([label, n]) => label + ' ' + amount(n)).join('　'))
  }
}

function account(column, agent) {
  for (const { minutes, remaining, resetsAt } of agent.quota || []) {
    if (!Number.isFinite(remaining)) continue
    const percent = Math.max(0, Math.min(100, Math.round(remaining * 10) / 10)) + '%'
    const group = add(column, 'div', 'window')
    const ring = add(group, 'div', 'ring')
    ring.style.setProperty('--remaining', percent)
    if (remaining <= 10) ring.style.setProperty('--accent', '#ff849d')
    add(ring, 'b', '', percent)
    const label = add(group, 'div', 'period')
    add(label, 'b', '', period(minutes) + '剩余')
    if (Number.isSafeInteger(resetsAt) && resetsAt > 0 && resetsAt <= 8.64e15) {
      const time = add(label, 'time')
      time.dataset.reset = resetsAt
      time.dateTime = new Date(resetsAt).toISOString()
    } else add(label, 'span', '', '重置时间未上报')
  }
  const credits = agent.credits
  if (credits?.unlimited || credits?.balance != null) {
    const inline = column.childElementCount > 0
    const box = add(column, 'div', inline ? 'credit' : 'amount')
    add(box, 'span', '', agent.host === 'codex' ? 'ChatGPT 积分' : '可用积分')
    const value = credits.unlimited ? '不限量' : String(credits.balance).replace(/^\d+/, digits =>
      digits.replace(/\B(?=(\d{3})+(?!\d))/g, ','))
    add(box, 'strong', '', value)
    if (!inline) add(box, 'span', '', '官方账户')
  }
  if (agent.wallets || agent.bonusWallets) wallets(column, agent)
  if (!column.childElementCount) {
    column.textContent = ({
      'signed-out': '未登录官方账号', checking: '正在查询额度…', disconnected: '等待额度连接',
      ready: agent.host === 'dsh' ? '暂无钱包' : '暂无额度数据',
    })[agent.accountStatus] || '额度暂不可用'
  }
}

function tokens(column, agent) {
  const usage = agent.tokenUsage
  const observed = usage?.scope === 'observed' || (agent.host === 'dsh' && usage?.scope !== 'conversation')
  function line(label, count) {
    if (!Number.isSafeInteger(count) || count < 0) return
    add(column, 'span', '', label + ' Token')
    add(column, 'b', '', count.toLocaleString('zh-CN'))
  }
  line('本轮', usage?.turn)
  line(observed ? '联动累计' : '对话', usage?.total)
  if (!column.childElementCount) {
    add(column, 'span', '', 'Token 用量')
    add(column, 'span', 'missing', agent.connected ? '未上报' : '—')
  }
}

function renderRow(list, agent) {
  const row = add(list, 'article')
  row.dataset.agent = agent.host
  const who = add(row, 'div', 'identity')
  const mark = add(who, 'span', 'logo')
  if (Object.hasOwn(logo, agent.host)) mark.innerHTML = logo[agent.host]
  else mark.textContent = agent.name?.[0] || '?'
  add(who, 'strong', '', agent.name || agent.host)
  const task = agent.enabled === false ? 'disabled' : !agent.connected ? 'offline' : agent.task
  const [label, symbol, color] = states[task] || states.unavailable
  const badge = add(who, 'span', 'status')
  if (color) badge.style.color = color
  badge.innerHTML = icons[symbol]
  badge.append(label)
  const column = add(row, 'div', 'account')
  if (agent.connected) account(column, agent)
  else column.textContent = agent.enabled === false ? '可在右键菜单开启联动' : '等待客户端连接'
  tokens(add(row, 'div', 'tokens'), agent)
}

export function createAgentPanel({ host, shortcuts, onClose }) {
  const { panel, header, rows: list, footer } = createPanelShell('closure-agents', 'Agent 监控')
  header.insertAdjacentHTML('beforeend', '<div class="switch" role="group" aria-label="重置时间显示方式">' +
    '<button>' + icons.calendar + '重置时间</button><button>' + icons.clock + '倒计时</button></div>')
  footer.innerHTML = '<span class="count"></span><span class="keys"></span><button>收起面板</button>'
  const buttons = panel.querySelectorAll('.switch button')
  const count = panel.querySelector('.count')
  const keys = panel.querySelector('.keys')
  let countdown = localStorage.getItem('closure-countdown') === '1'
  let timer, last
  const isOpen = () => !panel.hidden

  function refreshTimes() {
    const now = Date.now()
    for (const time of list.querySelectorAll('time')) {
      const text = resetText(Number(time.dataset.reset), countdown, now)
      if (time.textContent !== text) time.textContent = text
    }
  }

  function mode(value) {
    countdown = value
    buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(Boolean(i) === value)))
    refreshTimes()
  }
  buttons.forEach((button, i) => {
    button.onclick = () => {
      mode(Boolean(i))
      localStorage.setItem('closure-countdown', String(i))
    }
  })
  panel.querySelector('footer button').onclick = close

  function position() { positionBesidePet(panel, host) }

  function update(state) {
    if (panel.hidden) return
    const agents = state?.closureCompanion?.agents || []
    const key = JSON.stringify(agents)
    if (last === key) return
    last = key
    const scroll = list.scrollTop
    list.replaceChildren()
    // Match the icon registry's order and append new clients without a custom icon.
    const order = Object.keys(logo)
    const rank = agent => Object.hasOwn(logo, agent.host) ? order.indexOf(agent.host) : order.length
    for (const agent of [...agents].sort((a, b) => rank(a) - rank(b))) renderRow(list, agent)
    if (!agents.length) add(list, 'div', 'empty', state ? '暂无 Agent' : '正在读取联动状态…')
    const connected = agents.filter(a => a.connected).length
    count.textContent = connected + ' / ' + agents.length + ' 已连接'
    count.classList.toggle('online', connected > 0)
    refreshTimes()
    list.scrollTop = scroll
    position()
  }

  function open(state) {
    if (isOpen()) return
    if (!panel.isConnected) document.body.append(panel)
    panel.hidden = false
    mode(countdown)
    update(state)
    timer = setInterval(refreshTimes, 1000)
    keys.replaceChildren()
    shortcuts?.ready.then(({ config, warning }) => {
      const chord = config.enabled && config.bindings[2]
      if (chord && !warning?.includes(chord)) {
        for (const key of chord.split('+')) add(keys, 'kbd', '', key)
      }
    }).catch(() => {})
  }

  function close() {
    if (panel.hidden) return
    panel.hidden = true
    clearInterval(timer)
    list.replaceChildren()
    last = undefined
    onClose()
  }

  return { open, close, update, position, isOpen, contains: target => panel.contains(target),
    dispose() { close(); panel.remove() } }
}
