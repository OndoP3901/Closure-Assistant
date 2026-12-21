let interactive = false

window.closureCompanion.onCursor(({ x, y }) => {
  const withinWindow = x >= 0 && y >= 0 && x < innerWidth && y < innerHeight
  const panelTarget = withinWindow && document.elementFromPoint(x, y)?.closest('#dsh-closure-pet-settings, #closure-agents')
  const hit = withinWindow && window.__dshClosurePet?.hitTest?.(x, y)
  const dragging = document.documentElement.classList.contains('dshcl-dragging')
  const enabled = Boolean(dragging || panelTarget || hit)
  if (interactive !== enabled) {
    interactive = enabled
    window.closureCompanion.setInteractive(enabled)
  }
})
