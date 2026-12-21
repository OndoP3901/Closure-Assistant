import { createAudio } from '/dsh-closure/assets/src/audio.js'
import { createUpdates } from '/dsh-closure/assets/src/ui/updates.js'

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

function check(value, message) {
  if (!value) throw new Error(message)
}

export async function smoke(pet, parameters, untouchedAtLoad) {
  const invoke = window.__TAURI__.core.invoke
  const saved = await invoke('runtime_settings')
  for (const key of ['themeEnabled', 'codexLinked', 'dshLinked', 'workbuddyLinked', 'antigravityLinked', 'showOutsideCodex', 'startAtLogin', 'autoUpdate']) {
    const enabled = !saved[key]
    check((await invoke('set_runtime_setting', { key, enabled })).ok, 'Runtime toggle did not save: ' + key)
    check((await invoke('runtime_settings'))[key] === enabled, 'Runtime toggle did not update: ' + key)
    check((await invoke('set_runtime_setting', { key, enabled: saved[key] })).ok, 'Runtime toggle did not restore: ' + key)
  }
  const state = await invoke('linked_state')
  check(state.closureCompanion.agents?.length === 4 && Array.isArray(state.closureCompanion.accounts) && state.turnEnd.seq === 0, 'Missing integration state')
  check(pet.debug.mode === (parameters.has('canvas') ? 'canvas' : 'gl'), 'Incorrect renderer')
  const frames = pet.debug.frames
  await sleep(300)
  check(pet.debug.frames > frames && pet.debug.hitMask.ready, 'Animation or hit mask did not start')
  // Test the isolated player before the pet advances the native voice request counter.
  check(untouchedAtLoad, 'Smoke requires an untouched document')
  const audio = createAudio(() => ({ voice: true, voiceVolume: 0, voiceLanguage: 'zh' }))
  let duration
  check(await audio.playVoice('a34', value => { duration = value }, true), 'Native voice could not start')
  check(duration > 500 && audio.getVoiceState()?.volume === 0, 'Native voice duration or mute setting is incorrect')
  audio.setMuted(true)
  check(!audio.getVoiceState() && !await audio.playVoice('a34'), 'Mute did not stop and suppress voice')
  audio.setMuted(false)
  check(await audio.playVoice('a34', undefined, true), 'Unmute did not restore voice')
  audio.stopPreview()
  check(!audio.getVoiceState(), 'Native voice preview did not stop')
  pet.showBubble('博士，当然能用免单券摇奖！', 1000)
  const glyphs = await document.fonts.load('24px FusionPixel12', '然券摇奖')
  const bubbleText = document.querySelector('#dsh-closure-pet-bubble > div')
  check(glyphs.length === 1 && glyphs[0].status === 'loaded', 'Fusion Pixel did not load')
  check(bubbleText?.textContent.includes('摇奖') && getComputedStyle(bubbleText).fontFamily.includes('FusionPixel12'),
    'Bubble text did not render in Fusion Pixel')
  pet.openPanel()
  const panel = document.getElementById('dsh-closure-pet-settings')
  check(panel && getComputedStyle(panel).display === 'flex' && panel.textContent.includes('退出桌宠'), 'Settings panel is unavailable')
  const body = panel.querySelector('.rows')
  const footer = panel.querySelector('footer')
  const header = panel.querySelector('header')
  const voice = panel.querySelector('#dsh-closure-voice-queues')
  const headerTop = header.getBoundingClientRect().top
  voice.open = true
  await sleep(80)
  body.scrollTop = body.scrollHeight
  check(body.scrollTop > 0 && body.scrollWidth <= body.clientWidth && header.getBoundingClientRect().top === headerTop
    && footer.getBoundingClientRect().bottom <= innerHeight, 'Expanded voice settings displaced the panel controls')
  voice.open = false
  body.scrollTop = 0
  const bubbleToggle = panel.querySelector('input[aria-label="气泡"]')
  const bubbleEnabled = pet.settings.bubble
  bubbleToggle.click()
  check(bubbleToggle.checked === !bubbleEnabled && pet.settings.bubble === !bubbleEnabled, 'Bubble switch did not update')
  bubbleToggle.click()
  check(panel.querySelector('.settings-group h3')?.querySelector('input[aria-label="启用主题"][type="checkbox"]'), 'Missing theme switch at the top of the menu')
  check(![...panel.querySelectorAll('summary')].some(element => element.textContent === '恢复原外观'), 'Old appearance restore menu is still present')
  check(panel.querySelector('input[aria-label="WorkBuddy 联动"][type="checkbox"]'), 'WorkBuddy linkage toggle is unavailable')
  check(panel.querySelector('input[aria-label="Antigravity 联动"][type="checkbox"]'), 'Antigravity linkage toggle is unavailable')
  check(!panel.querySelector('input[aria-label="工具失败提示"]'), 'Old tool failure setting is still present')
  check(panel.querySelector('input[aria-label="自动检查更新"]') && saved.autoUpdate, 'Missing automatic update setting')
  const checkUpdate = panel.querySelector('[data-check-update]')
  check(checkUpdate, 'Missing check update button')
  checkUpdate.click()
  for (let i = 0; i < 40 && !panel.textContent.includes('已是最新版本'); i++) await sleep(25)
  check(panel.textContent.includes('已是最新版本'), 'Update result was not displayed')
  const preview = document.createElement('div')
  let approved
  const updates = createUpdates({
    status: async () => ({current:'1.2.0', state:{package:{version:'1.3.0', size:123456, notes:'<b>更新说明</b>'}}}),
    install: async version => { approved = version },
  }, preview, (label, handler) => {
    const button = document.createElement('button')
    button.textContent = label
    button.onclick = handler
    return button
  }, () => {})
  await updates.refresh()
  check(!approved && preview.textContent.includes('v1.3.0') && preview.textContent.includes('<b>更新说明</b>') && !preview.querySelector('b'),
    'Update offer installed without confirmation or rendered HTML')
  preview.querySelector('details button').click()
  check(approved === '1.3.0', 'Update confirmation did not use the displayed version')
  check(panel.textContent.includes('快捷键设置'), 'Missing shortcuts menu')
  const keys = panel.querySelector('[aria-label="录入Agent 监控"]')
  const details = keys.closest('details')
  details.open = true
  await window.closureCompanion.shortcuts.ready
  check(keys.textContent === 'Ctrl+Alt+Shift+Z', 'Incorrect default quota binding')
  const saveKeys = [...details.querySelectorAll('button')].find(b => b.textContent === '保存快捷键')
  const save = async () => {
    saveKeys.click()
    for (let i = 0; i < 50 && details.querySelector('fieldset').disabled; i++) await sleep(20)
    return details.querySelector('[role=status]').textContent
  }
  keys.click()
  pet.shortcut({ action: 'mute', chord: 'Ctrl+Alt+Shift+S' })
  check(!pet.sounds.muted && (await save()).includes('重复'), 'Duplicate shortcut was accepted or triggered')
  keys.click()
  window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyQ', ctrlKey: true, altKey: true }))
  check(keys.textContent === 'Ctrl+Alt+Q' && await save() === '已保存', 'Custom shortcut was not saved')
  await invoke('smoke_shortcut', { chord: 'Ctrl+Alt+Q' })
  for (let i = 0; i < 50 && !panel.hidden; i++) await sleep(20)

  const monitor = document.getElementById('closure-agents')
  check(panel.hidden && monitor && !monitor.hidden, 'Custom shortcut did not reach the pet')
  check(monitor.querySelector('.keys').textContent === 'CtrlAltQ', 'Monitor shows stale shortcut')
  monitor.querySelector('footer button').click()
  check(monitor.hidden, 'Monitor close button failed')
  pet.openPanel()
  details.querySelector('[aria-label="清除Agent 监控"]').click()
  check(keys.textContent === '未绑定' && await save() === '已保存', 'Individual shortcut was not cleared')
  details.querySelector('input').click()
  check(keys.disabled && await save() === '已保存', 'Global shortcuts were not disabled')
  ;[...details.querySelectorAll('button')].find(b => b.textContent === '恢复默认').click()
  check(!keys.disabled && keys.textContent === 'Ctrl+Alt+Shift+Z' && await save() === '已保存', 'Defaults were not restored')
  details.open = false
  const done = [...panel.querySelectorAll('button')].find(button => button.textContent === '完成')
  check(done, 'The settings Done button is unavailable')
  for (const [agent, name] of [['codex', 'Codex'], ['dsh', 'DSH'], ['workbuddy', 'WorkBuddy'], ['antigravity', 'Antigravity']]) {
    const status = panel.querySelector(`[data-agent-status="${agent}"]`)
    const launch = status?.closest('.integration')?.querySelector('button')
    check(status?.textContent === '等待连接' && status.previousElementSibling.textContent === name && launch?.getAttribute('aria-label') === '启动 ' + name,
      'Missing adjacent launch button for ' + name)
    check(getComputedStyle(launch).backgroundColor === getComputedStyle(done).backgroundColor
      && getComputedStyle(launch).borderRadius === getComputedStyle(done).borderRadius
      && getComputedStyle(launch).padding === getComputedStyle(done).padding,
    'Launch button styling differs from Done for ' + name)
    const key = agent + 'Linked'
    for (let attempt = 0; launch.disabled && attempt < 40; attempt++) await sleep(25)
    launch.click()
    let updated
    for (let attempt = 0; attempt < 40; attempt++) {
      updated = await invoke('runtime_settings')
      if (updated[key] && !launch.disabled) break
      await sleep(25)
    }
    check(updated[key], 'Launch did not enable linkage for ' + name)
    check((await invoke('set_runtime_setting', { key, enabled: saved[key] })).ok, 'Could not restore ' + name)
  }
  check(getComputedStyle(panel).fontFamily === getComputedStyle(monitor).fontFamily &&
    getComputedStyle(panel.querySelector('header')).backgroundImage === getComputedStyle(monitor.querySelector('header')).backgroundImage &&
    getComputedStyle(panel, '::after').backgroundImage === getComputedStyle(monitor, '::after').backgroundImage,
    'Settings and monitor panel styles differ')
  pet.closePanel()

  pet.hideBubble()
  pet.applyState({
    ...state,
    closureCompanion: {
      ...state.closureCompanion,
      agents: [{
        task: 'thinking', tokenUsage: { turn: 0, total: 4500 },
        host: 'codex', name: 'Codex', connected: true, source: 'official',
        quota: [
          { minutes: 300, remaining: 76.5, resetsAt: new Date(2099, 11, 21, 9, 7).getTime() },
          { minutes: 10080, remaining: 42, resetsAt: new Date(2099, 11, 26, 17, 30).getTime() },
        ],
        credits: { balance: '42' },
      }, {
        task: 'waiting', host: 'workbuddy', name: 'WorkBuddy', connected: true, accountStatus: 'ready', credits: {balance:'0'},
      }, {
        task: 'idle', host: 'antigravity', name: 'Antigravity', connected: true, accountStatus: 'ready',
        quota: [{ remaining: 60, resetsAt: new Date(2099, 11, 28, 8, 5).getTime() }],

      }, {
        host: 'dsh', name: 'DSH', connected: true, task: 'outputting',
        wallets: [{ currency: 'CNY', balance: '18.62' }], bonusWallets: [{ currency: 'CNY', balance: '2.40' }],
        tokenUsage: { total: 5, turn: null, scope: 'observed' },
      }],
    },
  })
  const canvas = document.querySelector('#dsh-closure-pet canvas')
  const bounds = canvas.getBoundingClientRect()
  let hit
  for (let y = Math.max(bounds.top, 0); y < Math.min(bounds.bottom, innerHeight) && !hit; y += 4) {
    for (let x = Math.max(bounds.left, 0); x < Math.min(bounds.right, innerWidth); x += 4) {
      if (pet.hitTest(x, y)) {
        hit = { clientX: x, clientY: y }
        break
      }
    }
  }
  check(hit, 'Could not find a desktop pet hit point for the quota test')
  const trigger = action => pet.shortcut({ action })
  const bubble = document.getElementById('dsh-closure-pet-bubble')
  const middle = (target, point = hit) => {
    const init = { bubbles: true, cancelable: true, button: 1, ...point }
    const handled = !target.dispatchEvent(new PointerEvent('pointerdown', init))
    target.dispatchEvent(new PointerEvent('pointerup', init))
    target.dispatchEvent(new MouseEvent('auxclick', init))
    return handled
  }
  check(!middle(canvas, {clientX: -1, clientY: -1}) && monitor.hidden, 'Middle click missed the pet but opened monitor')
  check(middle(canvas) && !monitor.hidden && bubble.style.opacity === '0', 'Middle click did not open monitor')
  check(!middle(monitor.querySelector('header')) && !monitor.hidden, 'Middle click inside monitor closed it')
  check(middle(canvas) && monitor.hidden && !document.documentElement.classList.contains('dshcl-dragging'),
    'Middle click did not close monitor or started dragging')
  const before = JSON.stringify(pet.settings)
  await invoke('smoke_shortcut', { chord: 'Ctrl+Alt+Shift+S' })
  for (let i = 0; i < 50 && !pet.sounds.muted; i++) await sleep(20)
  check(pet.sounds.muted && !pet.sounds.enabled, 'Mute did not disable sound')
  trigger('mute')
  check(!pet.sounds.muted && before === JSON.stringify(pet.settings), 'Mute changed saved audio settings')
  const position = JSON.stringify(pet.position)
  trigger('visibility')
  check(getComputedStyle(canvas).visibility === 'hidden' && !pet.hitTest(hit.clientX, hit.clientY), 'Hidden pet intercepts clicks')
  check(!middle(canvas) && monitor.hidden, 'Hidden pet captured middle click')
  trigger('settings')
  check(!panel.hidden, 'Settings shortcut failed while hidden')
  trigger('settings')
  check(panel.hidden, 'Settings did not close')

  trigger('quota')
  check(!monitor.hidden && bubble.style.opacity === '0' && getComputedStyle(canvas).visibility === 'hidden', 'Monitor revealed the hidden pet')
  const row = id => monitor.querySelector('[data-agent="' + id + '"]').textContent.replace(/\s+/g, '')
  const [absolute, relative] = monitor.querySelectorAll('.switch button')
  const priorMode = relative.getAttribute('aria-pressed') === 'true'
  absolute.click()
  check(row('codex').includes('思考中76.5%5小时剩余12/2109:07重置42%7天剩余12/2617:30重置ChatGPT积分42'),
    'Reset times are missing or paired with the wrong quota')
  check(row('antigravity').includes('空闲60%当前模型剩余12/2808:05重置') && row('antigravity').includes('未上报'),
    'Antigravity quota or usage is incorrect')
  check(row('workbuddy').includes('等待回答可用积分0'), 'Missing zero credits or pending question')
  check(row('codex').includes('本轮Token0对话Token4,500') && row('dsh').includes('输出中钱包余额¥21.02')
    && row('dsh').includes('联动累计Token5') && !row('dsh').includes('本轮Token'), 'Wrong usage or wallet assigned to agent')
  relative.click()
  check([...monitor.querySelectorAll('time')].every(time => time.textContent.includes('后重置')), 'Countdown failed')
  if (!priorMode) absolute.click()
  const agents = Array.from({ length: 12 }, (_, i) => ({ name: 'Agent ' + i, host: 'test' + i, connected: true, task: 'idle' }))
  const inject = agents => pet.applyState({ ...state, closureCompanion: { agents } })
  inject(agents)
  const rows = monitor.querySelector('.rows')
  check(rows.children.length === agents.length && rows.scrollHeight > rows.clientHeight && monitor.getBoundingClientRect().bottom <= innerHeight,
    'Long list was clipped or not scrollable')
  rows.scrollTop = 100
  inject([{ ...agents[0], task: 'error' }, ...agents.slice(1)])
  check(rows.scrollTop === 100 && row('test0').includes('任务失败'), 'Live update lost scroll position')
  inject([{ host: 'codex', enabled: false }, { host: 'dsh', enabled: true, connected: false }])
  check(row('codex').includes('未开启联动') && row('dsh').includes('未连接') && !monitor.textContent.includes('4,500'),
    'Monitor kept stale data')
  pet.applyState(state)
  trigger('quota')
  check(monitor.hidden, 'Second shortcut did not dismiss monitor')
  trigger('visibility')
  check(getComputedStyle(canvas).visibility === 'visible' && JSON.stringify(pet.position) === position, 'Visibility toggle moved the pet')
  trigger('visibility')
  trigger('reveal')
  check(getComputedStyle(canvas).visibility === 'visible', 'Tray did not override manual hiding')

  const wasEnabled = pet.settings.bubble
  pet.setSettings({ bubble: false })
  // Applying settings repositions the canvas against the screen edge.
  const moved = canvas.getBoundingClientRect()
  const point = { clientX: hit.clientX + moved.left - bounds.left, clientY: hit.clientY + moved.top - bounds.top }
  check(pet.hitTest(point.clientX, point.clientY), 'Lost pet hit point after repositioning')
  check(middle(canvas, point) && !monitor.hidden, 'Middle click requires speech bubbles')
  trigger('quota')
  check(monitor.hidden, 'Shortcut failed to close monitor opened with middle click')
  pet.openPanel()
  ;[...panel.querySelectorAll('button')].find(b => b.textContent === 'Agent 监控').click()
  check(!monitor.hidden && panel.hidden, 'Monitor requires bubbles or shortcut')
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  check(monitor.hidden, 'Escape did not close monitor')
  pet.setSettings({ bubble: wasEnabled })
}

export async function checkCursor(pet, { start, isPassingThrough, inspect }) {
  const waitFor = async (passingThrough, message) => {
    const deadline = performance.now() + 2000
    while (performance.now() < deadline) {
      if (await isPassingThrough() === passingThrough) return
      await sleep(25)
    }
    throw new Error(message)
  }

  check(await isPassingThrough(), 'Overlay intercepts input before hit testing')
  pet.openPanel()
  const panel = document.getElementById('dsh-closure-pet-settings')
  const bounds = panel.getBoundingClientRect()
  const inside = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }
  check(panel.contains(document.elementFromPoint(inside.x, inside.y)), 'Panel center is outside the hit-test viewport: ' + JSON.stringify({ inside, innerWidth, innerHeight, bounds }))
  inspect(() => inside)
  await start()
  await waitFor(false, 'Settings panel does not accept input')
  inspect(() => ({ x: -1, y: -1 }))
  await waitFor(true, 'Blank area does not pass input through')
  inspect(() => inside)
  await waitFor(false, 'Settings panel does not regain input')
  inspect(() => undefined)
  await waitFor(true, 'Overlay intercepts input after the renderer stops replying')
  inspect(() => inside)
  await waitFor(false, 'Settings panel does not regain input after a lost cursor reply')
  pet.shortcut({ action: 'quota' })
  inspect(() => ({ x: -1, y: -1 }))
  await waitFor(true, 'Monitor blocks the desktop')
  const button = document.querySelector('#closure-agents .switch button').getBoundingClientRect()
  inspect(() => ({ x: button.left + 5, y: button.top + 5 }))
  await waitFor(false, 'Monitor does not accept input')
  pet.closePanel()
}
