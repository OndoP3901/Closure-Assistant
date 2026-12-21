export const path = (content,view='0 0 24 24') => '<svg aria-hidden="true" viewBox="'+view+'" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'+content+'</svg>'
const pet = '<svg class="ca-pet" aria-hidden="true" viewBox="0 0 32 32" shape-rendering="crispEdges">'+
  '<path fill="#30234e" d="M4 2h4v2h3v2h10V4h3V2h4v10h2v3h2v10h-4v3h-4v2H8v-2H4v-3H0V15h2v-3h2Z"/>'+
  '<path fill="#ad94fb" d="M6 5h2v2h3v2h10V7h3V5h2v9h2v10h-3v3H7v-3H4V14h2Z"/>'+
  '<path fill="#f57ab7" d="M7 8h2v2h2v1H7Zm18 0h-2v2h-2v1h4ZM1 16h4v8H1Zm26 0h4v8h-4Z"/>'+
  '<path fill="#5a438d" d="M6 13h20v11h-2v2H8v-2H6Z"/><path fill="#281e48" d="M7 14h18v9h-2v1H9v-1H7Z"/>'+
  '<path fill="#7bf1db" d="M10 16h2v5h-2Zm10 0h2v5h-2Zm-6 4h1v1h2v-1h1v2h-4Z"/><path fill="#eee7ff" d="M9 10h9v2H9Zm11 0h2v2h-2Z"/>'+
  '<path fill="#ff8dcb" d="M24 24h2v3h-2zm-5 2h5v2h-5z"/></svg>'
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
