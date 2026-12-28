// Which app surfaces have asked this session to draw the pane. `$.ui.panes()` keeps one record for
// the whole session, so `isPlaced` can be true because the terminal docked the pane while a desktop
// or phone following the same session (Remote Control) shows none. Only a surface's own Pane render
// tells us it draws it.
const drawnOn = new Set<string>()

/** Records a Pane render on `surface`; true the first time, when the band there should redraw. */
export function notePaneDrawn(surface: string): boolean {
  if (drawnOn.has(surface)) return false
  drawnOn.add(surface)
  return true
}

/** Whether `surface` shows the pane, given the session-wide `isPlaced`. */
export function paneShownOn(surface: string, isPlaced: boolean): boolean {
  return isPlaced && (surface === 'terminal' || drawnOn.has(surface))
}

export function resetPaneSurfaces(): void {
  drawnOn.clear()
}
