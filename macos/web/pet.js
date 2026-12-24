import { commitDimensions, setup, options, native, speak, effect } from './settings.js';
import { FRAME, FRAMING, MODEL, DRAG_THRESHOLD_SQ } from './src/core/env.js';

const canvas = document.querySelector('canvas');
const status = document.querySelector('output');
const report = (error) => {
  status.textContent = String(error);
};
document.getElementById('quit').onclick = () => {
  panel(false);
  native('quit');
};

const tools = document.querySelector('.tools');
function panel(open) {
  if (open === !tools.hidden) return;
  tools.hidden = !open;
  native({ panel: open });
  if (!open) commitDimensions();
}
window.petSettings = () => panel(true);
const hideButton = document.getElementById('hide');
if (window.webkit?.messageHandlers?.pet) {
  hideButton.hidden = false;
  hideButton.onclick = () => {
    panel(false);
    native('hide');
  };
}
document.getElementById('close').onclick = () => panel(false);
canvas.addEventListener('contextmenu', (event) => {
  event.preventDefault();
  panel(true);
});
document.addEventListener('pointerdown', (event) => {
  if (!tools.contains(event.target) && event.button === 0) panel(false);
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') panel(false);
});
window.addEventListener('blur', () => {
  panel(false);
});

async function start() {
  setup();
  const base = './spine/' + MODEL;
  const texture = new Image();
  texture.src = base + '.png';
  const read = async (extension) => {
    const res = await fetch(base + extension);
    if (!res.ok) throw Error('无法加载 ' + extension);
    return res.text();
  };
  const [atlasText, json] = await Promise.all([read('.atlas'), read('.json'), texture.decode()]);
  const atlas = new spine.TextureAtlas(atlasText, () => new spine.canvas.CanvasTexture(texture));
  const data = new spine.SkeletonJson(new spine.AtlasAttachmentLoader(atlas)).readSkeletonData(
    JSON.parse(json),
  );
  const skeleton = new spine.Skeleton(data);
  const state = new spine.AnimationState(new spine.AnimationStateData(data));
  state.data.setMix('Interact', 'Idle', 0.18);
  state.setAnimation(0, 'Idle', true);
  const ctx = canvas.getContext('2d');
  const renderer = new spine.canvas.SkeletonRenderer(ctx);
  renderer.triangleRendering = true;
  // Cache only the current steady loop. Transitions and one-shot animations stay live.
  const frames = new Map();
  let cacheKey = '';
  let timer = 0;
  const REST_DELAY_MS = 60_000;
  let restAfter = performance.now() + REST_DELAY_MS;
  let lastIdleTime = 0;
  let pendingFrame = 0;
  let previous = performance.now();
  let deadline = previous;
  const visible = () => !document.hidden && window.petVisible !== false;

  function schedule() {
    cancelAnimationFrame(pendingFrame);
    clearTimeout(timer);
    if (!visible()) return;
    const delay = deadline - performance.now() - 9;
    if (delay > 5) {
      timer = setTimeout(() => {
        pendingFrame = requestAnimationFrame(frame);
      }, delay);
    } else {
      pendingFrame = requestAnimationFrame(frame);
    }
  }

  function resume() {
    previous = deadline = performance.now();
    schedule();
  }
  function wake() {
    restAfter = performance.now() + REST_DELAY_MS;
    resume();
  }
  window.addEventListener('pet-wake', wake);
  canvas.addEventListener('pointerdown', wake);
  window.addEventListener('resize', resume);
  document.addEventListener('visibilitychange', resume);
  window.addEventListener('pet-visibility', () => {
    if (window.petHidden) panel(false);
    resume();
  });

  function frame(now) {
    if (!visible()) return;
    if (now + 1 < deadline) {
      schedule();
      return;
    }
    state.update(Math.max(0, Math.min((now - previous) / 1000, 0.15)));
    previous = now;
    state.apply(skeleton);
    const track = state.getCurrent(0);
    const loop = track.loop && !track.mixingFrom && !track.next;
    const duration = track.animation.duration;
    const count = Math.max(1, Math.round(duration * (track.animation.name === 'Idle' ? 15 : 12)));
    const interval = loop ? (duration * 1000) / count : 1000 / options.fps;
    deadline = Math.max(deadline + interval, now + interval / 2);

    // Limit retained surfaces to about 24 MiB even on large Retina windows.
    const pixels = loop ? Math.floor((24 * 1024 * 1024) / (4 * count)) : Infinity;
    const density = Math.min(
      devicePixelRatio,
      Math.sqrt(pixels / (canvas.clientWidth * canvas.clientHeight)),
    );
    const w = Math.round(canvas.clientWidth * density);
    const h = Math.round(canvas.clientHeight * density);
    const flip = options.mirror === 'always' || (options.mirror === 'auto' && window.petLeftSide);
    const key = [track.animation.name, w, h, flip].join('/');
    if (key !== cacheKey) {
      for (const surface of frames.values()) surface.width = 0;
      frames.clear();
      cacheKey = key;
    }
    if (w !== canvas.width || h !== canvas.height) {
      canvas.width = w;
      canvas.height = h;
    }
    const animationTime = track.getAnimationTime();
    const index = Math.floor((animationTime * count) / duration) % count;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (loop && frames.has(index)) {
      ctx.drawImage(frames.get(index), 0, 0);
    } else {
      skeleton.updateWorldTransform();
      const scale = Math.min(w / FRAME.w, h / FRAME.h) / FRAMING;
      ctx.setTransform(
        scale,
        0,
        0,
        -scale,
        w / 2 - (FRAME.x + FRAME.w / 2) * scale,
        h / 2 + (FRAME.y + FRAME.h / 2) * scale,
      );
      if (flip) {
        ctx.translate(FRAME.x * 2 + FRAME.w, 0);
        ctx.scale(-1, 1);
      }
      renderer.draw(skeleton);
      if (loop) {
        const surface = document.createElement('canvas');
        surface.width = w;
        surface.height = h;
        surface.getContext('2d').drawImage(canvas, 0, 0);
        frames.set(index, surface);
      }
    }
    // Hold the neutral pose between full idle cycles, never partway through a gesture.
    const idle = loop && track.animation.name === 'Idle';
    if (idle && options.rest && now >= restAfter && animationTime < lastIdleTime) {
      deadline = now + 10000;
    }
    lastIdleTime = idle ? animationTime : 0;
    schedule();
  }
  window.petHit = (x, y, moved) => {
    if (!tools.hidden && tools.contains(document.elementFromPoint(x, y))) return true;
    const bounds = canvas.getBoundingClientRect();
    const px = Math.floor(((x - bounds.left) * canvas.width) / bounds.width);
    const py = Math.floor(((y - bounds.top) * canvas.height) / bounds.height);
    if (px < 0 || py < 0 || px >= canvas.width || py >= canvas.height) return false;
    const hit = ctx.getImageData(px, py, 1, 1).data[3] > 12;
    // Only actual pointer movement resets the idle timer, not the periodic alpha check.
    if (hit && moved) {
      const now = performance.now();
      if (now >= restAfter) resume();
      restAfter = now + REST_DELAY_MS;
    }
    return hit;
  };
  let active = false;
  let lastEvent = '';
  window.petEvent = (scene) => {
    if (!['start', 'completion', 'failure', 'interrupted', 'startup'].includes(scene)) return;
    if (scene === 'completion' && lastEvent === 'completion') return;
    lastEvent = scene;
    lastActivity = Date.now();
    document.getElementById('taskState').textContent =
      {
        start: '任务开始',
        completion: '本轮结束',
        failure: '任务失败',
        interrupted: '任务中断',
        startup: 'Codex 已启动',
      }[scene] +
      ' · ' +
      new Date().toLocaleTimeString();
    active = scene === 'start';
    if (window.petHidden) {
      state.setAnimation(0, active ? 'Special_B' : 'Idle', true);
      return;
    }
    state.setAnimation(
      0,
      active ? 'Special_B' : scene === 'failure' ? 'Sad_Begin' : 'Happy',
      active,
    );
    if (!active) state.addAnimation(0, 'Idle', true, 0);
    wake();
    if (scene === 'failure') effect('turnfail');
    speak(scene);
  };
  let lastActivity = Date.now();
  setInterval(() => {
    if (visible() && Date.now() - lastActivity >= 300000) {
      speak(active ? 'working' : 'idle');
      lastActivity = Date.now();
    }
  }, 15000);
  let down;
  canvas.onpointerdown = (e) => {
    if (e.button !== 0 || !e.isPrimary) return;
    canvas.setPointerCapture(e.pointerId);
    down = [e.clientX, e.clientY];
  };
  canvas.onpointermove = (e) => {
    if (!down || !e.isPrimary) return;
    if ((e.clientX - down[0]) ** 2 + (e.clientY - down[1]) ** 2 <= DRAG_THRESHOLD_SQ) return;
    down = null;
    // AppKit moves the window. Suppress the click after a drag.
  };
  canvas.onpointerup = (e) => {
    if (!down || !e.isPrimary) return;
    down = null;
    state.setAnimation(0, 'Interact', false);
    state.addAnimation(0, 'Idle', true, 0);
    lastActivity = Date.now();
    wake();
    effect('click');
    speak(active ? 'working' : 'standalone');
  };
  canvas.onlostpointercapture = canvas.onpointercancel = () => {
    down = null;
  };
  status.textContent = '';
  resume();
}
start().catch(report);
