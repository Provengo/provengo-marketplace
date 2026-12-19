import { atom, update } from 'claude-code'
import type { CoreEngineInterface } from 'claude-code'
import { hostArgv } from './lib'
import { UNBOUND_VIEW } from './paneState'
import type { OutboxItem, PaneState, WatchMsg } from './paneState'

// The plugin validator only accepts an atom defined in the same file that updates it, so this
// repeats paneState.ts's paneAtom exactly (same address, same shape): both name one stored value.
const paneAtom = atom(
  { plugin: 'vibe-web', key: 'pane' } as const,
  { view: UNBOUND_VIEW, connected: false } as PaneState,
  { shape: 'pane-v1' },
)

export type WatchDollar = Pick<CoreEngineInterface, 'state' | 'process' | 'env'>

export interface WatchOpts {
  onSubmit(item: OutboxItem): void
  onError(message: string): void
  platform?: string
  sessionId?: string
  // Seams for tests.
  now?: () => number
  setTimeout?: (fn: () => void, ms: number) => unknown
  clearTimeout?: (id: unknown) => void
}

export interface WatchHandle {
  send(cmd: object): Promise<void>
  stop(): void
}

// A restart delay doubles from 1s up to 30s. A child that dies within 5s of starting, without
// ever sending a state, counts as a rapid failure; after 5 in a row we stop and say so.
const BASE_DELAY_MS = 1000
const MAX_DELAY_MS = 30000
const RAPID_MS = 5000
const MAX_RAPID_FAILURES = 5

export function parseWatchLine(line: string): WatchMsg | null {
  try {
    const s = line.trim()
    if (s === '') return null
    const v: unknown = JSON.parse(s)
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return null
    const m = v as Record<string, unknown>
    const obj = (x: unknown) => typeof x === 'object' && x !== null && !Array.isArray(x)
    if (m.t === 'state' && obj(m.view)) return m as unknown as WatchMsg
    if (m.t === 'submit' && obj(m.item)) return m as unknown as WatchMsg
    if (m.t === 'error' && typeof m.message === 'string') return m as unknown as WatchMsg
    return null
  } catch {
    return null
  }
}

export function startWatch($: WatchDollar, opts: WatchOpts): WatchHandle {
  const now = opts.now ?? (() => Date.now())
  const timerApi = globalThis as unknown as {
    setTimeout(fn: () => void, ms: number): unknown
    clearTimeout(id: unknown): void
  }
  const setT = opts.setTimeout ?? ((fn: () => void, ms: number) => timerApi.setTimeout(fn, ms))
  const clearT = opts.clearTimeout ?? ((id: unknown) => timerApi.clearTimeout(id))

  let stopped = false
  let token: { token: unknown } | undefined
  let timer: unknown
  let rapid = 0
  let run = 0

  const setConnected = (connected: boolean) =>
    update($, paneAtom, s => ({ ...s, connected })).catch(() => undefined)

  const route = (msg: WatchMsg) => {
    try {
      if (msg.t === 'state') {
        rapid = 0
        void update($, paneAtom, () => ({ view: msg.view, connected: true })).catch(() => undefined)
      } else if (msg.t === 'submit') opts.onSubmit(msg.item)
      else opts.onError(msg.message)
    } catch {
      // A failing callback must never stop the reader.
    }
  }

  async function launch(): Promise<void> {
    if (stopped) return
    const mine = ++run
    const startedAt = now()
    let child: { token: unknown } | undefined
    try {
      const platform =
        opts.platform ?? (globalThis as { process?: { platform?: string } }).process?.platform ?? 'linux'
      const sessionId = opts.sessionId ?? (await $.env.get('CLAUDE_CODE_SESSION_ID'))
      const env: Record<string, string> = sessionId ? { CLAUDE_CODE_SESSION_ID: sessionId } : {}
      child = (await $.process.open({ argv: hostArgv(platform, ['vibe-engine', 'watch']), env })) as { token: unknown }
      if (stopped) {
        await $.process.close({ token: child.token as never }).catch(() => undefined)
        return
      }
      token = child as { token: unknown }
      let buf = ''
      for (;;) {
        const piece = (await $.process.read({ token: child.token as never })) as {
          stream?: string
          text?: string
          exit?: unknown
        }
        if (piece.exit !== undefined) break
        if (piece.stream !== 'stdout' || typeof piece.text !== 'string') continue
        buf += piece.text
        let i: number
        while ((i = buf.indexOf('\n')) >= 0) {
          const msg = parseWatchLine(buf.slice(0, i))
          buf = buf.slice(i + 1)
          if (msg) route(msg)
        }
      }
    } catch {
      // Fall through: a failed open or read is handled like an exit.
    }
    if (child) await $.process.close({ token: child.token as never }).catch(() => undefined)
    if (mine !== run || stopped) return
    token = undefined
    await setConnected(false)
    if (stopped) return
    rapid = now() - startedAt < RAPID_MS ? rapid + 1 : 0
    if (rapid >= MAX_RAPID_FAILURES) {
      opts.onError('Lost the live link to Vibe-testing. Run /pvg-vibe-web again to reconnect.')
      return
    }
    const delay = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** Math.max(0, rapid - 1))
    timer = setT(() => {
      timer = undefined
      void launch()
    }, delay)
  }

  void launch()

  return {
    async send(cmd: object): Promise<void> {
      if (!token) throw new Error("Can't reach Vibe-testing right now.")
      await $.process.send({ token: token.token as never, text: JSON.stringify(cmd) + '\n' })
    },
    stop(): void {
      stopped = true
      if (timer !== undefined) {
        clearT(timer)
        timer = undefined
      }
      const t = token
      token = undefined
      if (t) {
        void $.process.end({ token: t.token as never }).catch(() => undefined)
        void $.process.close({ token: t.token as never }).catch(() => undefined)
      }
    },
  }
}





