const { Channel, invoke } = window.__TAURI__.core
let cursorHandler
let wantsPointer = false
const voiceEpoch = Math.floor(performance.timeOrigin) * 1024
const untouchedAtLoad = !navigator.userActivation.hasBeenActive
const shortcuts = new Channel()
shortcuts.onmessage = event => window.__dshClosurePet?.shortcut?.(event)

function applyRuntimeSetting(result) {
  const linked = String(Boolean(result.codexLinked || result.dshLinked || result.workbuddyLinked || result.antigravityLinked))
  if (result.ok && !parameters.has('smoke') && parameters.get('codexLinked') !== linked) {
    const url = new URL(location.href)
    url.searchParams.set('codexLinked', linked)
    setTimeout(() => location.replace(url), 0)
  }
  return result
}

window.closureCompanion = {
  updates: {
    status: () => invoke('update_status'),
    check: () => invoke('check_update', { automatic: false }),
    install: version => invoke('install_update', { version }),
  },
  shortcuts: {
    ready: invoke('subscribe_shortcuts', { channel: shortcuts }),
    async save(config) {
      await invoke('save_shortcuts', { config })
      const status = await this.ready
      status.config = structuredClone(config)
      status.warning = ''
    },
    record: enabled => invoke('record_shortcut', { enabled }),
    overlay: (visible, showPet) => invoke('shortcut_overlay', { visible, showPet }).catch(console.error),
  },
  onCursor: (callback) => { cursorHandler = callback },
  setInteractive: (enabled) => { wantsPointer = enabled },
  quit: () => invoke('quit'),
  getLinkedState: () => invoke('linked_state'),
  getRuntimeSettings: () => invoke('runtime_settings'),
  setRuntimeSetting: (key, enabled) => invoke('set_runtime_setting', { key, enabled }).then(result => {
    if (key === 'autoUpdate' && enabled && result.ok && !parameters.has('smoke')) {
      automaticCheck(window.__dshClosurePet)
    }
    return applyRuntimeSetting(result)
  }),
  launchAgent: agent => invoke('launch_agent', { agent }).then(applyRuntimeSetting),
  nativeVoice: {
    play: (language, id, volume, request) => invoke('play_voice', { language, id, volume, request: voiceEpoch + request }),
    stop: (request) => invoke('stop_voice', { request: voiceEpoch + request }),
    setVolume: (volume, request) => invoke('voice_volume', { volume, request: voiceEpoch + request }),
  },
}

const cursor = new Channel()
let inspectSample
cursor.onmessage = ({ x, y, sequence }) => {
  const point = inspectSample ? inspectSample() : { x, y }
  if (!point) return
  try {
    cursorHandler?.(point)
  } finally {
    invoke('cursor_result', { sequence, interactive: wantsPointer }).catch(console.error)
  }
}

async function runSmoke(pet, parameters) {
  const { smoke, checkCursor } = await import('/smoke.js')
  await smoke(pet, parameters, untouchedAtLoad)
  await checkCursor(pet, {
    start: () => invoke('start_cursor', { channel: cursor }),
    isPassingThrough: () => invoke('smoke_cursor_passthrough'),
    inspect: callback => { inspectSample = callback },
  })
}

const parameters = new URLSearchParams(location.search)
async function automaticCheck(pet) {
  try {
    const version = await invoke('check_update', { automatic: true })
    if (version && !document.hidden && !pet.layers.overlay && !pet.lastState?.work?.active) {
      pet.notifyUpdate(version)
    }
  } catch {
    // Offline checks stay quiet. The menu shows the result and offers a retry.
  }
}
const waitForPet = setInterval(() => {
  const pet = window.__dshClosurePet
  if (pet?.phase === 'failed') {
    clearInterval(waitForPet)
    invoke('frontend_failed', { message: pet.error }).catch(console.error)
  } else if (pet?.phase === 'running') {
    clearInterval(waitForPet)
    const testing = parameters.has('smoke')
    const ready = invoke('frontend_ready')
    if (testing) {
      ready.then(() => runSmoke(pet, parameters))
        .then(() => invoke('smoke_result', { message: null }))
        .catch(error => invoke('smoke_result', { message: String(error) }))
    } else ready.then(() => {
      setTimeout(() => {
        // Only compare local calendar dates here. Rust deduplicates requests across restarts.
        let day = new Date().toDateString()
        automaticCheck(pet)
        setInterval(() => {
          const today = new Date().toDateString()
          if (day === today) return
          day = today
          automaticCheck(pet)
        }, 60000)
      }, 10000)
      return invoke('start_cursor', { channel: cursor })
    }).catch(console.error)
  }
}, 50)
