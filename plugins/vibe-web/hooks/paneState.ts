import { atom } from 'claude-code'

// Local mirror of the engine's pane contract (by shape only; nothing is imported from the engine).
export interface PaneSuite {
  id: string
  title: string
  status: string
  percent?: number
  stage?: string
  activity?: string
  testsOutdated?: boolean
  // Whose turn this suite is, decided by the engine (autopilot- and diagnosing-aware). Optional so
  // an older engine that does not send it still renders via the status fallback in suiteAttention.
  attention?: 'working' | 'your-turn' | 'idle'
  latestRun?: { status: 'running' | 'done'; finished?: number; total?: number | null; summary?: string }
}

export interface PaneNeed {
  id: string
  // 'data' is a make-test-data wait (login/plan/restore/question/failure): display-only here,
  // answered on the Before I scan page or via the assistant — never clickable-to-answer in the pane.
  kind: 'approval' | 'alert' | 'card' | 'data'
  suiteId: string | null
  title: string
  label: string
  chatId?: string
  cardId?: string
  // For an alert: the presses the engine takes, with their words, and whether it is answered in
  // words. Optional: engines before 0.5.1 send none, and the old fixed pair is drawn.
  answers?: { retry?: string; dismiss?: string; chat: boolean }
  // What the alert asks or found, one line.
  detail?: string
}

export interface AttachView {
  session: boolean
  pane: boolean
  mode: 'engine-run' | 'mirror' | 'informational'
}

// A tool-readiness warning (e.g. Provengo missing), by shape only.
export interface ToolWarning {
  id: string
  ok: boolean
  detail: string
  hint?: string
  guide?: { action: 'install' | 'update'; platform?: string }
}

// The project's coarse stage, mirrored from the engine, so the pane can say the right thing.
export type PaneStage = 'none' | 'before-scan' | 'scanning' | 'scanned' | 'suites'

export interface PaneView {
  suites: PaneSuite[]
  needsYou: PaneNeed[]
  workingNow: number
  // Optional so older stored views still load; the engine always sends it.
  stage?: PaneStage
  attach: AttachView
  toolWarning?: ToolWarning | null
  // Count of known project site bugs; optional so older stored views still load.
  siteBugs?: number
  // True when the user's autopilot mode is on; optional so older stored views still load.
  autopilot?: boolean
  // A newer engine is on npm; the note stays until the engine restarts. Optional: older engines omit it.
  update?: { version: string } | null
}

export interface OutboxItem {
  kind: 'message' | 'ask'
  text: string
  id: string
  at: string
  context?: unknown
}

export type WatchMsg =
  | { t: 'state'; view: PaneView }
  | { t: 'submit'; item: OutboxItem }
  | { t: 'error'; message: string; cmd?: string; status?: number }

export interface PaneState {
  view: PaneView
  connected: boolean
  // Plugin-tracked facts for the onboarding cues; all optional so older stored values still load.
  pageUrl?: string
  termsAccepted?: boolean
  launchedWithRequest?: boolean
  // The attached MCP is older than the running engine: only a full Claude Code restart fixes it.
  engineStale?: boolean
  // Sticky: true once any engine connected this session; resets on a full Claude restart.
  everConnected?: boolean
  // This project's engine is gone: being brought back, shut down on purpose, or not startable. Absent while all is well.
  link?: 'reconnecting' | 'stopped' | 'failed'
  // Where the "Restart to update" confirmation stands; absent until the person presses it.
  updateRestart?: { phase: 'restarting'; since?: number } | { phase: 'agents-active'; count: number }
  // A cancellable countdown before the engine installs a newer version at start; absent when none is running.
  updateCountdown?: { version: string; secondsLeft: number }
  // A newer published version of this plugin, and how updating to it stands.
  pluginUpdate?: { version: string; phase: 'offer' | 'updating' | 'done' | 'failed' }
}

// What the pane shows before a project is bound.
export const UNBOUND_VIEW: PaneView = {
  suites: [],
  needsYou: [],
  workingNow: 0,
  stage: 'none',
  attach: { session: false, pane: false, mode: 'engine-run' },
  toolWarning: null,
  siteBugs: 0,
  autopilot: false,
}

export const paneAtom = atom(
  { plugin: 'vibe-web', key: 'pane' } as const,
  { view: UNBOUND_VIEW, connected: false } as PaneState,
  { shape: 'pane-v2' },
)
