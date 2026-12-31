import type { PaneState } from './paneState'

export interface ReviveDeps {
  /** False once another link replaced this one, or the session ended. */
  current(): boolean
  /** The person ran /pvg-vibe-stop. */
  stopped(): boolean
  engineGone(): Promise<boolean>
  /** An update is restarting the engine: it comes back by itself. */
  restarting(): Promise<boolean>
  /** A project is on disk and the engine left its marker: it died. A shutdown on purpose removes the marker. */
  crashed(): Promise<boolean>
  /** A reconnect is still going on (it may be installing an update). */
  busy(): boolean
  reconnect(): Promise<void>
  show(link: PaneState['link']): Promise<void>
  sleep(ms: number): Promise<void>
}

const PAUSE_MS = 3000
const MAX_TRIES = 3

/** Brings back a project whose engine went away while the session is open, and keeps the pane telling the truth about it. */
export async function revive(d: ReviveDeps): Promise<void> {
  let tries = 0
  while (d.current()) {
    // Read before the engine is looked for: a restart that ends in between must not read as a shutdown.
    const restarting = await d.restarting()
    // Back up: the watch finds it by itself.
    if (!(await d.engineGone())) return d.show(undefined)
    if (!restarting) {
      if (d.stopped() || (tries === 0 && !(await d.crashed()))) return d.show('stopped')
      if (tries >= MAX_TRIES && !d.busy()) return d.show('failed')
    }
    await d.show('reconnecting')
    if (!restarting) {
      if (!d.busy()) tries++
      await d.reconnect()
    }
    if (!d.current()) return
    await d.sleep(PAUSE_MS)
  }
}
