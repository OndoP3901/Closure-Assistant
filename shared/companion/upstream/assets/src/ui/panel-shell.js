export const path = (content,view='0 0 24 24') => '<svg aria-hidden="true" viewBox="'+view+'" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'+content+'</svg>'
// 卫戍协议「“全能的”可露希尔」终端主题 (ac_s_closur).
const pet = `<svg class="ca-pet" aria-hidden="true" viewBox="0 0 32 32" shape-rendering="crispEdges">
  <path fill="#241c4a" d="M4 3H9V4H11V6H13V5H19V6H21V4H23V3H28V4H30V6H31V8H32V14H31V17H32V19H29V18H28V16H27V11H26V16H28V23H26V25H24V27H22V29H10V27H8V25H6V23H4V16H6V11H5V16H4V18H3V19H0V17H1V14H0V8H1V6H2V4H4Z"/>
  <path fill="#a48bf6" d="M4 5H8V7H6V8H5V10H4V16H3V15H2V8H3V6H4ZM24 5H28V6H29V8H30V15H29V16H28V10H27V8H26V7H24Z"/>
  <path fill="#6654ba" d="M2 12H4V16H3V17H1V16H2ZM28 12H30V16H31V17H29V16H28ZM7 11H25V24H23V26H21V27H11V26H9V24H7Z"/>
  <path fill="#af97ff" d="M12 7H20V8H23V10H25V23H23V25H9V23H7V10H9V8H12Z"/>
  <path fill="#281d4d" d="M10 13H22V14H24V22H22V24H10V22H8V14H10Z"/>
  <path fill="#ff83b9" d="M7 6H9V9H7ZM23 6H25V9H23ZM5 16H8V22H5ZM24 16H27V22H24ZM24 22H26V25H24V27H19V25H23V24H24Z"/>
  <path fill="#7bf4e5" d="M11 16h2v5h-2ZM19 16h2v5h-2ZM14 20h1v1h2v-1h1v2h-4Z"/>
  <path fill="#96fff9" d="M10 9h2v2h-2ZM13 10h6v2h-6ZM20 9h2v2h-2Z"/>
</svg>`
export const logo = {
  codex:path('<path stroke-width="2.2" d="M6.5 19h-1a4 4 0 0 1-1.2-7.8 7.6 7.6 0 0 1 14.8-1.7 4.8 4.8 0 0 1-.5 9.5H17M8 10.5l3 3-3 3m5 0h3"/>'),
  antigravity:path('<path stroke="#538aff" stroke-width="3.1" d="M2.5 19C7 18 8.4 4 12 4"/><path stroke="#ff5c73" stroke-width="3.1" d="M12 4c2 0 3 4.2 4.5 8"/><path stroke="#efa638" stroke-width="3.1" d="M16.5 12q.8 2.4 2 4.4"/><path stroke="#27bc8c" stroke-width="3.1" d="M18.5 16.4q1.4 2.3 3 2.6"/>'),
  workbuddy:path('<path fill="currentColor" stroke="none" d="m2 5 5 2 3 8 2-5 2 5 3-8 5-2-5 13-4 1-1-3-1 3-4-1Z"/><path fill="currentColor" stroke="none" d="M10 3h4v4h-4z"/>'),
  dsh:path('<path fill="currentColor" stroke="none" d="M1 8q3-2 6 1 5 5 9 4-1-3 2-6 1-1 4-1l-1 3 3 1q-1 2-5 2-1 6-7 7C6 20 4 12 1 11l3 1Zm6 3q4 8 9 5c-4 0-5-3-9-5Z"/><path d="M14 8q-1-3-4-3m5 2 1-3"/>')
}

export function createPanelShell(id, title) {
  const panel = document.createElement('section')
  panel.id = id
  panel.className = 'closure-panel'
  panel.setAttribute('aria-label', title)
  panel.hidden = true
  panel.innerHTML = '<header>' + pet + '<div class="brand"><small>CLOSURE ASSISTANT</small><h2></h2></div></header>' +
    '<div class="rows"></div><footer></footer>'
  panel.querySelector('h2').textContent = title
  return { panel, header: panel.querySelector('header'), rows: panel.querySelector('.rows'), footer: panel.querySelector('footer') }
}

export function positionBesidePet(panel, host) {
  if (panel.hidden) return
  const pet = host.getBoundingClientRect()
  const w = panel.offsetWidth, h = panel.offsetHeight
  const x = pet.left >= w + 20 ? pet.left - w - 12 : pet.right + w + 20 <= innerWidth
    ? pet.right + 12 : pet.left + (pet.width - w) / 2
  const y = pet.top + (pet.height - h) / 2
  panel.style.left = Math.round(Math.max(8, Math.min(x, innerWidth - w - 8))) + 'px'
  panel.style.top = Math.round(Math.max(8, Math.min(y, innerHeight - h - 8))) + 'px'
}
