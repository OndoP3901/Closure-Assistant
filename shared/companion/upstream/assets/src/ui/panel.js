import { SIZE_MIN, SIZE_MAX, OPACITY_MIN, FPS_MIN, FPS_MAX, BUBBLE_FONT_MIN, BUBBLE_FONT_MAX, BUBBLE_SCALE_MIN, BUBBLE_SCALE_MAX, VOICE_LANGUAGES } from '../shared/protocol.js'
import { createVoiceQueues } from './voice-queues.js'
import { createShortcuts } from './shortcuts.js'
import { createUpdates } from './updates.js'
import { createPanelShell, logo, path, positionBesidePet } from './panel-shell.js'

const agents = [['codex', 'Codex'], ['antigravity', 'Antigravity'], ['workbuddy', 'WorkBuddy'], ['dsh', 'DSH']]
const icons = {
  agents: path('<rect x="2" y="3" width="8" height="8" rx="2"/><rect x="14" y="13" width="8" height="8" rx="2"/><path d="M14 7h4v3M6 14v3h4"/>'),
  general: path('<path d="M3 6h7m4 0h7M3 12h3m4 0h11M3 18h11m4 0h3"/><circle cx="12" cy="6" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="16" cy="18" r="2"/>'),
  appearance: path('<rect x="3" y="3" width="18" height="14" rx="3"/><path d="M8 21h8m-4-4v4m-2-10 2-4 2 4"/>'),
  sound: path('<path d="M3 10v4m4-8v12m5-15v18m5-15v12m4-8v4"/>'),
  monitor: path('<circle cx="12" cy="12" r="9"/><path d="M12 3v9h9"/>'),
  mute: path('<path d="M11 4 5 9H2v6h3l6 5zM16 9l6 6m0-6-6 6"/>'),
  exit: path('<path d="M12 2v9m-6-6a9 9 0 1 0 12 0"/>'),
}

function element(parent, tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  parent.append(node)
  return node
}

function actionButton(label, handler, icon) {
  const button = document.createElement('button')
  button.type = 'button'
  if (icon) button.innerHTML = icon
  button.append(label)
  button.addEventListener('click', handler)
  return button
}

function section(column, label, icon) {
  const group = element(column, 'section', 'settings-group')
  const heading = element(group, 'h3')
  heading.innerHTML = icon
  heading.append(label)
  return group
}

function row(group, label) {
  const control = element(group, 'div', 'setting')
  element(control, 'span', '', label)
  return control
}

function toggle(label, checked, onChange) {
  const input = document.createElement('input')
  input.type = 'checkbox'
  input.checked = checked
  input.setAttribute('aria-label', label)
  input.addEventListener('change', () => onChange(input.checked))
  return input
}

export function createPanel(deps) {
  const { settings, saveSettings } = deps
  let panel, runtimePoll, shortcuts, muteButton, panelApi
  const panelIsOpen = () => Boolean(panel && !panel.hidden)
  function positionPanel() {
    if (panelIsOpen()) positionBesidePet(panel, deps.host)
  }
  function syncMute() {
    if (!muteButton) return
    const muted = deps.isMuted()
    muteButton.lastChild.textContent = muted ? '解除静音' : '一键静音'
    muteButton.setAttribute('aria-pressed', String(muted))
  }

  function buildPanel() {
    const shell = createPanelShell('dsh-closure-pet-settings', '桌宠设置')
    panel = shell.panel
    const { header, rows, footer } = shell
    if (deps.shortcuts) {
      const quick = element(header, 'div', 'switch')
      muteButton = actionButton('一键静音', () => deps.shortcut({ action: 'mute' }), icons.mute)
      syncMute()
      const monitor = actionButton('Agent 监控', () => deps.shortcut({ action: 'quota' }), icons.monitor)
      monitor.title = '在桌宠上按鼠标中键也可打开或收起面板'
      quick.append(muteButton, monitor)
    }
    const left = element(rows, 'div', 'settings-column')
    const right = element(rows, 'div', 'settings-column')
    const integrations = section(left, 'Agent 联动', icons.agents)
    const general = section(left, '常规设置', icons.general)
    const appearance = section(right, '外观与气泡', icons.appearance)
    const audio = section(right, '声音与配音', icons.sound)

    const runtimeControls = {}
    let updates
    const agentRows = new Map()
    let busy = false
    const runtimeStatus = document.createElement('div')
    runtimeStatus.setAttribute('role', 'status')
    runtimeStatus.className = 'runtime-status'
    function disableRuntime(disabled) {
      busy = disabled
      for (const input of Object.values(runtimeControls)) input.disabled = disabled
      for (const { button } of agentRows.values()) if (button) button.disabled = disabled
    }
    function syncRuntime(value, announce = true) {
      for (const [key, input] of Object.entries(runtimeControls)) input.checked = value[key] === true
      for (const [agent, { status }] of agentRows) {
        const connected = value.integrations?.[agent]?.status === 'connected'
        status.classList.toggle('connected', connected)
        status.textContent = connected ? '已连接' : '等待连接'
      }
      if (announce) runtimeStatus.textContent = value.startupError || ''
    }
    async function refreshRuntime(passive = false) {
      if (!deps.getRuntimeSettings || busy) return
      updates?.refresh()
      if (!passive) disableRuntime(true)
      try {
        const value = await deps.getRuntimeSettings()
        if (!value) throw new Error('No settings')
        if (!passive || !busy) syncRuntime(value, !passive)
      } catch {
        if (!passive) runtimeStatus.textContent = '设置未读取，请重新打开菜单。'
      } finally {
        if (!passive) disableRuntime(false)
        positionPanel()
      }
    }
    function runtimeToggle(key, label) {
      const checkbox = toggle(label, false, async checked => {
        disableRuntime(true)
        runtimeStatus.textContent = ''
        try {
          const result = await deps.setRuntimeSetting(key, checked)
          if (!result?.ok) throw new Error(result?.error || '设置未保存，请重试。')
          syncRuntime(result)
        } catch (error) {
          checkbox.checked = !checked
          runtimeStatus.textContent = error.message
        } finally {
          disableRuntime(false)
          positionPanel()
        }
      })
      runtimeControls[key] = checkbox
      return checkbox
    }
    if (deps.setRuntimeSetting) {
      const theme = element(integrations.firstElementChild, 'label', 'theme-toggle', '启用主题')
      theme.append(runtimeToggle('themeEnabled', '启用主题'))
      for (const [agent, name] of agents) {
        const line = element(integrations, 'div', 'integration')
        line.dataset.agent = agent
        const mark = element(line, 'span', 'logo')
        if (Object.hasOwn(logo, agent)) mark.innerHTML = logo[agent]
        else mark.textContent = name[0]
        const identity = element(line, 'div', 'agent-name')
        element(identity, 'strong', '', name)
        const status = element(identity, 'span', 'connection', '等待连接')
        status.dataset.agentStatus = agent
        let button
        if (deps.launchAgent) {
          button = actionButton('启动', () => launchAgent(agent, name))
          button.setAttribute('aria-label', '启动 ' + name)
          line.append(button)
        }
        line.append(runtimeToggle(agent + 'Linked', name + ' 联动'))
        agentRows.set(agent, { status, button })
      }
      integrations.append(runtimeStatus)
      for (const [key, label] of [['showOutsideCodex', '在桌面和其他软件中显示'], ['startAtLogin', '开机自启'], ['autoUpdate', '自动检查更新']]) {
        row(general, label).append(runtimeToggle(key, label))
      }
    }

    async function launchAgent(agent, name) {
      disableRuntime(true)
      runtimeStatus.textContent = '正在启动 ' + name + '…'
      positionPanel()
      try {
        syncRuntime(await deps.launchAgent(agent))
      } catch (error) {
        runtimeStatus.textContent = typeof error === 'string' ? error : error?.message || (name + ' 操作失败。')
      } finally {
        disableRuntime(false)
        positionPanel()
      }
    }

    if (deps.updates) updates = createUpdates(deps.updates, general, actionButton, positionPanel)
    if (deps.shortcuts) {
      shortcuts = createShortcuts({ api: deps.shortcuts, panel: general, button: actionButton, reposition: positionPanel })
    }

    // Keep every control in sync when reopening after external settings changes.
    const syncControls = []
    function options(group, label, key, choices, onSelect) {
      const control = element(row(group, label), 'div', 'switch')
      control.setAttribute('role', 'group')
      control.setAttribute('aria-label', label)
      const sync = () => {
        for (const button of control.children) {
          button.setAttribute('aria-pressed', String(button.value === settings[key]))
        }
      }
      for (const [value, text] of Object.entries(choices)) {
        const button = actionButton(text, () => {
          settings[key] = value
          saveSettings(key === 'voiceLanguage')
          onSelect()
          sync()
        })
        button.value = value
        if (key === 'voiceLanguage') button.dataset.voiceLanguage = value
        else button.dataset.value = value
        control.append(button)
      }
      syncControls.push(sync)
    }
    function settingToggle(group, label, key, onChange) {
      const checkbox = toggle(label, settings[key], checked => {
        settings[key] = checked
        saveSettings(true)
        onChange(checked)
      })
      row(group, label).append(checkbox)
      syncControls.push(() => { checkbox.checked = settings[key] })
    }
    function range(group, label, key, min, max, step, format, onInput) {
      const control = row(group, label)
      const wrap = element(control, 'div', 'slider')
      const slider = element(wrap, 'input')
      slider.type = 'range'
      slider.min = String(min)
      slider.max = String(max)
      slider.step = String(step)
      slider.setAttribute('aria-label', label)
      const value = element(wrap, 'span')
      function sync() {
        slider.value = String(settings[key])
        value.textContent = format(settings[key])
        slider.setAttribute('aria-valuetext', value.textContent)
      }
      slider.addEventListener('input', () => {
        settings[key] = slider.valueAsNumber
        sync()
        saveSettings(false)
        onInput?.()
      })
      syncControls.push(sync)
      return slider
    }
    const percent = value => Math.round(value * 100) + '%'
    options(appearance, '镜像', 'mirror', { auto: '自动', always: '始终', never: '不镜像' }, deps.resolveFlip)
    range(appearance, '大小', 'size', SIZE_MIN, SIZE_MAX, 0.05, percent, () => {
      deps.layout()
      deps.repositionForAnchor()
    })
    range(appearance, '帧率', 'fps', FPS_MIN, FPS_MAX, 1, value => value + ' FPS')
    range(appearance, '透明度', 'opacity', OPACITY_MIN, 1, 0.05, percent, deps.applyOpacity)
    settingToggle(appearance, '气泡', 'bubble', enabled => { if (!enabled) deps.hideBubble() })
    range(appearance, '对话字号', 'bubbleFontSize', BUBBLE_FONT_MIN, BUBBLE_FONT_MAX, 1, value => value + ' px', deps.refreshBubble)
    range(appearance, '气泡大小', 'bubbleScale', BUBBLE_SCALE_MIN, BUBBLE_SCALE_MAX, 0.05, percent, deps.refreshBubble)
      .title = '调整气泡宽度与留白，文字由对话字号独立控制。'

    const previews = element(general, 'details')
    element(previews, 'summary', '', '预览表情')
    const previewButtons = element(previews, 'div', 'preview-buttons')
    for (const [label, name, index] of [
      ['哭脸', 'Sad_Begin'], ['委屈待机', 'Sad_Idle'], ['庆祝', 'Happy'], ['开场', 'Special_A'],
      ['思考', 'Special_B'], ['说话', 'Talk'], ['互动一', 'Interact', 0], ['互动二', 'Interact', 1],
    ]) {
      previewButtons.append(actionButton(label, () => { closePanel(); deps.preview(name, index) }))
    }
    previews.addEventListener('toggle', positionPanel)

    function playClick() {
      if (!settings.sound) return
      deps.audioEnsure()
      deps.loadSounds()
      deps.playSound('click')
    }
    settingToggle(audio, '音效', 'sound', playClick)
    range(audio, '音效音量', 'volume', 0, 1, 0.05, percent).addEventListener('change', playClick)
    const voiceQueues = createVoiceQueues({ ...deps, positionPanel })
    settingToggle(audio, '角色配音', 'voice', () => {
      deps.updateVoice()
      if (voiceQueues.menu.open) voiceQueues.refresh()
    })
    range(audio, '配音音量', 'voiceVolume', 0, 1, 0.05, percent, deps.setVoiceVolume)
    options(audio, '配音语言', 'voiceLanguage', VOICE_LANGUAGES, deps.updateVoice)
    audio.append(voiceQueues.menu)
    // Reveal newly expanded controls beneath the fixed header.
    rows.addEventListener('toggle', event => {
      const menu = event.target
      if (menu.tagName !== 'DETAILS' || !menu.open || panel.hidden) return
      requestAnimationFrame(() => {
        if (menu.open && !panel.hidden) {
          menu.scrollIntoView({ block: menu.offsetHeight > rows.clientHeight ? 'start' : 'nearest' })
        }
      })
    }, true)

    if (deps.quit) {
      const quit = actionButton('退出桌宠', deps.quit, icons.exit)
      quit.className = 'quit'
      footer.append(quit)
    }
    const reset = actionButton('重置位置', deps.resetPosition)
    reset.className = 'reset'
    footer.append(reset, actionButton('完成', closePanel))
    document.body.append(panel)
    return { sync: () => syncControls.forEach(sync => sync()), voiceQueues, refreshRuntime }
  }

  function openPanel() {
    if (!panel) panelApi = buildPanel()
    panelApi.sync()
    panel.hidden = false
    panelApi.refreshRuntime()
    if (deps.getRuntimeSettings && !runtimePoll) {
      runtimePoll = setInterval(() => panelApi.refreshRuntime(true), 2000)
    }
    if (panelApi.voiceQueues.menu.open) panelApi.voiceQueues.refresh()
    positionPanel()
  }

  function closePanel() {
    clearInterval(runtimePoll)
    runtimePoll = 0
    if (panel) panel.hidden = true
    shortcuts?.close()
    deps.onClose?.()
    deps.stopVoicePreview()
  }

  function dispose() {
    shortcuts?.close()
    clearInterval(runtimePoll)
    panel?.remove()
    panel = null
    panelApi = null
  }

  return { open: openPanel, close: closePanel, isOpen: panelIsOpen, position: positionPanel,
    contains: target => !!panel?.contains(target), dispose, syncMute, capture: chord => shortcuts?.capture(chord) }
}
