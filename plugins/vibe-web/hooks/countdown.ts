import { atom, update } from 'claude-code'
import type { CoreEngineInterface } from 'claude-code'
import { UNBOUND_VIEW } from './paneState'
import type { PaneState } from './paneState'

// The plugin validator only accepts an atom defined in the same file that updates it, so this
// repeats paneState.ts's paneAtom exactly (same address, same shape): both name one stored value.
const paneAtom = atom(
  { plugin: 'vibe-web', key: 'pane' } as const,
  { view: UNBOUND_VIEW, connected: false } as PaneState,
  { shape: 'pane-v2' },
)

export const COUNTDOWN_SECONDS = 5
// A last-resort bound a little past the countdown, so even a dead clock cannot wedge a launch.
const BACKSTOP_MS = COUNTDOWN_SECONDS * 1000 + 1000

type CountdownDollar = Pick<CoreEngineInterface, 'state' | 'clock'>

// The countdown now on screen, if any. The pane/band Cancel button reaches it through here, since
// the render hook that draws the button is a different dispatch from the launch that awaits it.
let active: { cancel(): void } | undefined

/** Cancel the on-screen update countdown (keep the current version this launch). No-op when none runs. */
export function cancelUpdateCountdown(): void {
  active?.cancel()
}

/**
 * Show a cancellable countdown in the pane/band and resolve whether to install the update:
 * true when the seconds run out (or anything in the UI path fails), false when Cancel is pressed.
 * Always settles within about COUNTDOWN_SECONDS, never throws, and leaves no timer or pane entry behind.
 */
export function runUpdateCountdown($: CountdownDollar, latest: string): Promise<boolean> {
  return new Promise<boolean>(resolve => {
    let done = false
    let left = COUNTDOWN_SECONDS
    let tick: { cancel(): void } | undefined
    let backstop: unknown
    const version = latest || 'a new version'
    const timerApi = globalThis as unknown as {
      setTimeout?: (fn: () => void, ms: number) => unknown
      clearTimeout?: (id: unknown) => void
    }

    const show = (secondsLeft: number | null) =>
      update($, paneAtom, (s: PaneState) => {
        const { updateCountdown, ...rest } = s
        return secondsLeft === null ? rest : { ...rest, updateCountdown: { version, secondsLeft } }
      })

    const finish = (install: boolean) => {
      if (done) return
      done = true
      if (active === handle) active = undefined
      try {
        tick?.cancel()
      } catch {
        // Nothing more to stop.
      }
      try {
        if (backstop !== undefined) timerApi.clearTimeout?.(backstop)
      } catch {
        // Nothing more to clear.
      }
      resolve(install)
      // Clear the entry after settling, so a slow or failing store can never hold the launch.
      try {
        void show(null).catch(() => undefined)
      } catch {
        // The entry was never written, or the store is unavailable.
      }
    }
    const handle = { cancel: () => finish(false) }

    try {
      active = handle
      backstop = timerApi.setTimeout?.(() => finish(true), BACKSTOP_MS)
      void show(left).then(
        () => {
          if (done) return
          try {
            tick = $.clock.every(1000, () => {
              if (done) return
              left -= 1
              if (left <= 0) {
                finish(true)
                return
              }
              void show(left).catch(() => undefined)
            })
            // Cancelled or finished while the timer was being created.
            if (done) tick.cancel()
          } catch {
            finish(true)
          }
        },
        () => finish(true),
      )
    } catch {
      finish(true)
    }
  })
}
