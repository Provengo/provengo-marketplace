import { atom, read, update } from 'claude-code'
import type { CoreEngineInterface } from 'claude-code'
import { hostArgv } from './lib'
import { UNBOUND_VIEW } from './paneState'
import type { OutboxItem, PaneStage, PaneState, PaneView, ToolWarning, WatchMsg } from './paneState'

// The plugin validator only accepts an atom defined in the same file that updates it, so this
// repeats paneState.ts's paneAtom exactly (same address, same shape): both name one stored value.
const paneAtom = atom(
  { plugin: 'vibe-web', key: 'pane' } as const,
  { view: UNBOUND_VIEW, connected: false } as PaneState,
  { shape: 'pane-v2' },
)

// Merge plugin-tracked facts (page URL, terms, launch request) into the pane state.
export function setPaneFacts(
  $: WatchDollar,
  patch: Pick<PaneState, 'pageUrl' | 'termsAccepted' | 'launchedWithRequest' | 'engineStale' | 'link'>,
): Promise<void> {
  return update($, paneAtom, s => ({ ...s, ...patch })).then(
    () => undefined,
    () => undefined,
  )
}

export type WatchDollar = Pick<CoreEngineInterface, 'state' | 'process' | 'env'>

export interface WatchOpts {
  onSubmit(item: OutboxItem): void
  onError(message: string): void
  onState?: (view: PaneView) => void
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
  /** Arms the expiry of the restarting note entered at since, so it reverts even if no new state line arrives. */
  armRestartExpiry(since: number): void
}

// Restart delay is 1s doubling per consecutive failure, capped at 30s. Only a child that stays up
// for 30s straight resets the count (one state line does not). After 6 restarts without a
// sustained run we stop restarting and say so once.
const BASE_DELAY_MS = 1000
const MAX_DELAY_MS = 30000
const SUSTAINED_MS = 30000
const MAX_RESTARTS = 6
const MAX_BUF = 1_000_000
// How long the "Updating and restarting" note may stand (the engine's restart-marker window).
const RESTART_NOTE_MS = 90_000

const STAGES: readonly PaneStage[] = ['none', 'before-scan', 'scanning', 'scanned', 'suites']

// A state whose view lacks the expected parts is filled from the unbound view, so drawing never crashes.
function safeView(v: unknown): PaneView {
  const o = (typeof v === 'object' && v !== null ? v : {}) as Partial<PaneView>
  const at = o.attach
  const upd = safeUpdate(o.update)
  return {
    suites: Array.isArray(o.suites) ? o.suites : [],
    needsYou: Array.isArray(o.needsYou) ? o.needsYou : [],
    workingNow: typeof o.workingNow === 'number' ? o.workingNow : 0,
    stage: STAGES.includes(o.stage as PaneStage) ? (o.stage as PaneStage) : 'none',
    attach: typeof at === 'object' && at !== null ? { ...UNBOUND_VIEW.attach, ...at } : UNBOUND_VIEW.attach,
    toolWarning: safeWarning(o.toolWarning),
    siteBugs: typeof o.siteBugs === 'number' && o.siteBugs > 0 ? o.siteBugs : 0,
    autopilot: o.autopilot === true,
    ...(upd ? { update: upd } : {}),
  }
}

function safeUpdate(u: unknown): { version: string } | null {
  if (typeof u !== 'object' || u === null || Array.isArray(u)) return null
  const v = (u as { version?: unknown }).version
  return typeof v === 'string' && v !== '' ? { version: v } : null
}

function safeWarning(w: unknown): ToolWarning | null {
  if (typeof w !== 'object' || w === null || Array.isArray(w)) return null
  const o = w as Record<string, unknown>
  if (typeof o.detail !== 'string') return null
  const out: ToolWarning = { id: typeof o.id === 'string' ? o.id : '', ok: o.ok === true, detail: o.detail }
  if (typeof o.hint === 'string') out.hint = o.hint
  const g = o.guide
  if (typeof g === 'object' && g !== null && ((g as { action?: unknown }).action === 'install' || (g as { action?: unknown }).action === 'update')) {
    const gg = g as { action: 'install' | 'update'; platform?: unknown }
    out.guide = typeof gg.platform === 'string' ? { action: gg.action, platform: gg.platform } : { action: gg.action }
  }
  return out
}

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
  let restartTimer: unknown
  let attempt = 0
  let run = 0

  const setConnected = (connected: boolean) =>
    update($, paneAtom, s => ({ ...s, connected })).catch(() => undefined)

  // The newest state not saved yet. One save runs at a time and always takes the newest, so a burst can never leave an older state in the pane.
  let unsaved: PaneView | undefined
  let saving = false
  async function saveNewest(): Promise<void> {
    if (saving) return
    saving = true
    try {
      while (unsaved && !stopped) {
        const view = unsaved
        unsaved = undefined
        // Once the engine no longer reports an update (it restarted into the new version), the restart
        // confirmation is over: forget it so the next update starts from the plain note.
        await update($, paneAtom, (s: PaneState) => {
          const { updateRestart, ...rest } = s
          // The restarting note is bounded by the restart-marker window: an engine still reporting an update after it
          // came back on the old version (soft-failed install) reverts to the plain note so the person can retry.
          const expired = updateRestart?.phase === 'restarting' && updateRestart.since !== undefined && now() - updateRestart.since >= RESTART_NOTE_MS
          return { ...rest, view, connected: true, everConnected: true, ...(view.update && updateRestart && !expired ? { updateRestart } : {}) }
        }).catch(() => undefined)
      }
    } finally {
      saving = false
    }
  }

  const route = (msg: WatchMsg) => {
    if (stopped) return
    try {
      if (msg.t === 'state') {
        const view = safeView(msg.view)
        unsaved = view
        void saveNewest()
        opts.onState?.(view)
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
      child = (await $.process.open({ argv: hostArgv(platform, ['provengo-vibe', 'watch']), env })) as { token: unknown }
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
        if (buf.length > MAX_BUF) buf = '' // no line end in sight: drop it
      }
    } catch {
      // Fall through: a failed open or read is handled like an exit.
    }
    if (child) await $.process.close({ token: child.token as never }).catch(() => undefined)
    if (mine !== run || stopped) return
    token = undefined
    await setConnected(false)
    if (stopped) return
    if (now() - startedAt >= SUSTAINED_MS) attempt = 0
    if (attempt >= MAX_RESTARTS) {
      try {
        opts.onError('Lost the live link to Vibe-testing. Run /pvg-vibe-web again to reconnect.')
      } catch {
        // A failing callback must not become an unhandled rejection.
      }
      return
    }
    const delay = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** attempt)
    attempt++
    timer = setT(() => {
      timer = undefined
      void launch()
    }, delay)
  }

  const armRestartExpiry = (since: number): void => {
    if (stopped) return
    if (restartTimer !== undefined) clearT(restartTimer)
    const delay = Math.max(0, RESTART_NOTE_MS - (now() - since))
    restartTimer = setT(() => {
      restartTimer = undefined
      void update($, paneAtom, (s: PaneState) => {
        const r = s.updateRestart
        if (r?.phase !== 'restarting' || r.since !== since || !s.view.update) return s
        const { updateRestart, ...rest } = s
        return rest
      }).catch(() => undefined)
    }, delay)
  }

  void launch()

  // After a remount the pane may already be restarting: re-arm so the note still reverts on time.
  void read($, paneAtom).then(
    (s: PaneState) => {
      const r = s.updateRestart
      if (r?.phase === 'restarting' && r.since !== undefined && restartTimer === undefined) armRestartExpiry(r.since)
    },
    () => undefined,
  )

  return {
    armRestartExpiry,
    async send(cmd: object): Promise<void> {
      if (!token) throw new Error("Can't reach Vibe-testing right now.")
      await $.process.send({ token: token.token as never, text: JSON.stringify(cmd) + '\n' })
    },
    stop(): void {
      stopped = true
      void setConnected(false)
      if (restartTimer !== undefined) {
        clearT(restartTimer)
        restartTimer = undefined
      }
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



// The live watch handle is not serializable, so it cannot sit in an atom. The pane's press
// handler reaches it through this module ref instead.
let activeWatch: WatchHandle | null = null

export function setActiveWatch(h: WatchHandle | null): void {
  activeWatch = h
}

/** Called by the pane when it enters the restarting note: starts the timer that ends it. */
export function armRestartExpiry(since: number): void {
  activeWatch?.armRestartExpiry(since)
}

export function sendWatchCommand(cmd: object): Promise<void> {
  if (!activeWatch) return Promise.reject(new Error("Can't reach Vibe-testing right now."))
  return activeWatch.send(cmd)
}
