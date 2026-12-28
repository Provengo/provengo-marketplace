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

export const COUNTDOWN_SECONDS = 10
// A last-resort bound a little past the countdown, so even a dead clock cannot wedge a launch.
const BACKSTOP_MS = COUNTDOWN_SECONDS * 1000 + 1000

type CountdownDollar = Pick<CoreEngineInterface, 'state' | 'clock'>

// The countdown now on screen, if any. The pane/band Cancel button reaches it through here, since
// the render hook that draws the button is a different dispatch from the launch that awaits it.
let active: { cancel(): void; result?: Promise<boolean> } | undefined

/** Cancel the on-screen update countdown (keep the current version this launch). No-op when none runs. */
export function cancelUpdateCountdown(): void {
  active?.cancel()
}

/**
 * Show a cancellable countdown in the pane/band and resolve whether to install the update:
 * true when the seconds run out (or anything in the UI path fails), false when Cancel is pressed.
 * Always settles within about COUNTDOWN_SECONDS, never throws, and leaves no timer or pane entry behind.
 * There is one countdown on screen, so a launch that arrives while it runs shares its answer.
 */
export function runUpdateCountdown($: CountdownDollar, latest: string): Promise<boolean> {
  if (active?.result) return active.result
  let done = false
  let left = COUNTDOWN_SECONDS
  let settle: (install: boolean) => void = () => undefined
  let stopBackstop: () => void = () => undefined
  let tick: { cancel(): void } | undefined
  const version = latest || 'a new version'

  // One write at a time, each storing the state as it is when the write runs. The last write is
  // always the one that clears the entry, so a slow store cannot bring an old number back.
  let writes: Promise<unknown> = Promise.resolve()
  const show = () => {
    const write = writes.then(() =>
      update($, paneAtom, (s: PaneState) => {
        const { updateCountdown, ...rest } = s
        return done ? rest : { ...rest, updateCountdown: { version, secondsLeft: left } }
      }),
    )
    writes = write.catch(() => undefined)
    return write
  }

  const finish = (install: boolean) => {
    if (done) return
    done = true
    if (active === handle) active = undefined
    for (const stop of [() => tick?.cancel(), stopBackstop]) {
      try {
        stop()
      } catch {
        // Nothing more to stop.
      }
    }
    settle(install)
    // Clear the entry after settling, so a slow or failing store can never hold the launch.
    void show().catch(() => undefined)
  }
  const handle: { cancel(): void; result?: Promise<boolean> } = { cancel: () => finish(false) }
  handle.result = new Promise<boolean>(resolve => void (settle = resolve))
  active = handle

  try {
    stopBackstop = startBackstop($, () => finish(true))
    void show().then(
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
            void show().catch(() => undefined)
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
  return handle.result
}

/**
 * Start the last-resort timer and return how to stop it. It prefers the real-time timer, which works
 * even when the session clock is dead, and uses the session clock where there is no global setTimeout.
 */
function startBackstop($: CountdownDollar, fire: () => void): () => void {
  const timerApi = globalThis as unknown as {
    setTimeout?: (fn: () => void, ms: number) => unknown
    clearTimeout?: (id: unknown) => void
  }
  if (typeof timerApi.setTimeout === 'function') {
    const id = timerApi.setTimeout(fire, BACKSTOP_MS)
    return () => timerApi.clearTimeout?.(id)
  }
  const timer = $.clock.every(BACKSTOP_MS, fire)
  return () => timer.cancel()
}
