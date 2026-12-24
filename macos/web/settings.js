import {
  dialogue,
  VOICE_SCENES,
  DEFAULT_VOICE_QUEUES,
  voiceLanguageFor,
} from './src/core/dialogue.js';
import { normalizeSettings, SETTINGS_DEFAULTS } from './src/shared/protocol.js';
import { createVoiceRotation } from './src/core/voice-rotation.js';
const $ = (id) => document.getElementById(id);
const languages = { ja: '日语', zh: '中文', en: '英语', ko: '韩语' };
let stored = {};
try {
  stored = JSON.parse(localStorage.getItem('pet-options') || '{}');
} catch {}
const cfg = normalizeSettings(stored, {
  ...SETTINGS_DEFAULTS,
  volume: 0.25,
  voiceLanguage: localStorage.getItem('pet-language') || 'ja',
  voiceVolume: Number(localStorage.getItem('pet-volume') ?? 25) / 100,
});
const overrides = { ...(stored.sceneOverrides || {}) };
const rotation = createVoiceRotation();
const all = Object.keys(dialogue);
const player = new Audio();
const fx = new Audio();
let bubbleTimer;
cfg.muted = stored.muted === true;
cfg.rest = stored.rest !== false;
cfg.bubbleTheme = ['dark', 'light', 'auto'].includes(stored.bubbleTheme)
  ? stored.bubbleTheme
  : 'auto';
const sceneLabels = {
  standalone: '互动',
  start: '任务开始',
  working: '任务中',
  completion: '本轮结束',
  failure: '任务失败',
  interrupted: '已中断',
  startup: 'Codex',
  idle: '闲置',
  question: '提问',
  answer: '回答',
};
function applyMute() {
  player.muted = fx.muted = cfg.muted;
  if (cfg.muted) {
    player.pause();
    fx.pause();
    document.querySelector('canvas').setAttribute('aria-label', '可露希尔，桌宠已静音');
  } else document.querySelector('canvas').setAttribute('aria-label', '可露希尔，点击互动');
}
window.addEventListener('pet-visibility', () => {
  if (!window.petHidden) return;
  player.pause();
  fx.pause();
  clearTimeout(bubbleTimer);
  $('bubble').hidden = true;
  applyMute();
});
function applyTheme() {
  $('bubble').classList.toggle(
    'dark',
    cfg.bubbleTheme === 'dark' ||
      (cfg.bubbleTheme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches),
  );
}
export const options = cfg;
export function native(msg) {
  window.webkit?.messageHandlers.pet.postMessage(msg);
}
export function bubble(text, label = '互动') {
  clearTimeout(bubbleTimer);
  $('bubble').hidden = !cfg.bubble;
  if (!cfg.bubble) return;
  $('bubbleLabel').textContent = label;
  const body = $('bubbleText'),
    width = body.clientWidth;
  const style = getComputedStyle(body),
    measure = document.createElement('canvas').getContext('2d');
  measure.font = style.fontSize + ' ' + style.fontFamily;
  const linesPerPage = Math.max(
    1,
    Math.floor(($('bubble').clientHeight * 0.49 - 17) / parseFloat(style.lineHeight)),
  );
  const lines = [];
  let line = '';
  for (const ch of text) {
    if (line && measure.measureText(line + ch).width > width - 3) {
      lines.push(line);
      line = '';
    }
    line += ch;
  }
  if (line) lines.push(line);
  function page() {
    body.textContent = lines.splice(0, linesPerPage).join('\n');
    bubbleTimer = setTimeout(
      lines.length
        ? page
        : () => {
            $('bubble').hidden = true;
          },
      Math.max(2600, body.textContent.length * 145),
    );
  }
  page();
}
export function effect(id) {
  if (cfg.sound && !cfg.muted) {
    fx.src = './sounds/' + id + '.wav';
    fx.volume = cfg.volume;
    fx.play().catch(() => {});
  }
}
function save() {
  localStorage.setItem('pet-options', JSON.stringify({ ...cfg, sceneOverrides: overrides }));
}
const dimensions = new Set(['size', 'bubbleFontSize', 'bubbleScale']);
let pending = {};

export function commitDimensions() {
  const changed = Object.keys(pending).some((key) => pending[key] !== cfg[key]);
  Object.assign(cfg, pending);
  pending = {};
  if (!changed) return;
  appearance();
  save();
}

function appearance() {
  document.documentElement.style.setProperty('--pet-size', cfg.size);
  document.querySelector('canvas').style.opacity = cfg.opacity;
  $('bubbleText').style.fontSize = cfg.bubbleFontSize + 'px';
  document.documentElement.style.setProperty('--cloud-scale', cfg.bubbleScale);
  if (!cfg.bubble) $('bubble').hidden = true;
  native({ size: cfg.size, cloudScale: cfg.bubbleScale });
}
let activeTitle = '';
function play(id, preview = false, label = '试听') {
  if (!id) return;
  const lang = voiceLanguageFor(id, cfg.voiceLanguage);
  activeTitle = languages[lang] + ' · ' + dialogue[id][0];
  $('caption').textContent = activeTitle;
  bubble(dialogue[id][1], label);
  if (cfg.muted || (!cfg.voice && !preview)) return;
  player.src = './voices/' + lang + '/' + id + '.m4a';
  player.volume = cfg.voiceVolume;
  player.play().catch(() => {
    $('caption').textContent = '配音播放失败：' + activeTitle;
  });
}
player.ontimeupdate = () => {
  if (!player.paused && player.currentTime > 0)
    document
      .querySelector('canvas')
      .setAttribute(
        'aria-label',
        '可露希尔，正在播放 ' + activeTitle + '，音量 ' + Math.round(player.volume * 100) + '%',
      );
};
player.onended = () =>
  document
    .querySelector('canvas')
    .setAttribute('aria-label', '可露希尔，点击播放语音，拖动移动窗口');
const queues = { standalone: all, ...DEFAULT_VOICE_QUEUES, failure: ['a32'], interrupted: ['b19'] };
export function speak(scene) {
  const q = overrides[scene] ?? queues[scene];
  if (q?.length) play(rotation(scene, q), false, sceneLabels[scene]);
  else bubble(sceneLabels[scene], sceneLabels[scene]);
}
function renderQueue() {
  const scene = $('scene').value;
  const selected = overrides[scene] ?? queues[scene];
  $('custom').checked = Object.hasOwn(overrides, scene);
  $('queue').replaceChildren();
  for (const id of all) {
    const label = document.createElement('label'),
      box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = selected.includes(id);
    box.disabled = !$('custom').checked;
    box.onchange = () => {
      overrides[scene] = box.checked
        ? [...overrides[scene], id]
        : overrides[scene].filter((x) => x !== id);
      save();
    };
    label.append(box, dialogue[id][0]);
    $('queue').append(label);
  }
}
export function setup() {
  $('rest').checked = cfg.rest;
  $('rest').onchange = () => {
    cfg.rest = $('rest').checked;
    save();
    window.dispatchEvent(new Event('pet-wake'));
  };
  $('mute').checked = cfg.muted;
  applyMute();
  $('mute').onchange = () => {
    cfg.muted = $('mute').checked;
    applyMute();
    save();
  };
  for (const radio of document.querySelectorAll('[name=bubbleTheme]')) {
    radio.checked = radio.value === cfg.bubbleTheme;
    radio.onchange = () => {
      cfg.bubbleTheme = radio.value;
      applyTheme();
      save();
    };
  }
  applyTheme();
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
  $('language').value = cfg.voiceLanguage;
  $('language').onchange = (e) => {
    player.pause();
    cfg.voiceLanguage = e.target.value;
    save();
  };
  $('volume').value = Math.round(cfg.voiceVolume * 100);
  const volume = () => {
    $('vol').textContent = $('volume').value + '%';
    cfg.voiceVolume = Number($('volume').value) / 100;
    player.volume = cfg.voiceVolume;
  };
  volume();
  $('volume').oninput = () => {
    volume();
    save();
  };
  for (const [key, title, min, max, step] of [
    ['size', '角色大小', 0.6, 2, 0.05],
    ['opacity', '角色透明度', 0.3, 1, 0.05],
    ['fps', '互动帧率', 30, 60, 1],
    ['bubbleFontSize', '气泡字号', 12, 36, 1],
    ['bubbleScale', '气泡缩放', 0.6, 1.6, 0.05],
  ]) {
    const l = document.createElement('label'),
      i = document.createElement('input'),
      v = document.createElement('span');
    i.type = 'range';
    Object.assign(i, { min, max, step, value: cfg[key] });
    v.textContent = i.value;
    i.id = key;
    i.oninput = () => {
      v.textContent = i.value;
      if (dimensions.has(key)) {
        pending[key] = i.valueAsNumber;
        return;
      }
      cfg[key] = i.valueAsNumber;
      if (key === 'opacity') document.querySelector('canvas').style.opacity = cfg.opacity;
      save();
    };
    l.append(title, i, v);
    $('appearance').append(l);
  }
  const l = document.createElement('label'),
    box = document.createElement('input');
  box.type = 'checkbox';
  box.checked = cfg.bubble;
  box.onchange = () => {
    cfg.bubble = box.checked;
    if (!cfg.bubble) $('bubble').hidden = true;
    save();
  };
  l.append(box, '显示气泡');
  $('appearance').append(l);
  $('fxvol').value = Math.round(cfg.volume * 100);
  const fxvol = () => {
    cfg.volume = Number($('fxvol').value) / 100;
    $('fxlabel').textContent = $('fxvol').value + '%';
    fx.volume = cfg.volume;
  };
  fxvol();
  $('fxvol').oninput = () => {
    fxvol();
    save();
  };
  for (const key of ['voice', 'sound']) {
    $(key).checked = cfg[key];
    $(key).onchange = () => {
      cfg[key] = $(key).checked;
      if (key === 'voice' && !cfg.voice) player.pause();
      save();
    };
  }
  $('mirror').value = cfg.mirror;
  $('mirror').onchange = () => {
    cfg.mirror = $('mirror').value;
    save();
  };
  for (const id of all) $('clip').add(new Option(dialogue[id][0], id));
  $('preview').onclick = () => play($('clip').value, true);
  for (const [id, name] of Object.entries({
    standalone: '独立互动',
    ...VOICE_SCENES,
    failure: '任务失败',
    interrupted: '任务中断',
  }))
    $('scene').add(new Option(name, id));
  $('scene').onchange = renderQueue;
  $('custom').onchange = () => {
    const s = $('scene').value;
    if ($('custom').checked) overrides[s] = [...queues[s]];
    else delete overrides[s];
    save();
    renderQueue();
  };
  renderQueue();
  appearance();
  $('usage').onclick = () => {
    $('metrics').textContent = '正在查询…';
    native('usage');
  };
  $('theme').onclick = () => native('theme');
  $('launch').onclick = () => native('launch');
  window.petMetrics = (text) => {
    $('metrics').textContent = text;
  };
}
