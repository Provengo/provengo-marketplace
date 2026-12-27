import { atom, read } from 'claude-code'
import type { On } from 'claude-code'
import { answerNeed, canAnswerInline } from './answers'
import type { AnswerAction } from './answers'
import { UNBOUND_VIEW } from './paneState'
import type { PaneNeed, PaneStage, PaneState, PaneSuite } from './paneState'
import { sendWatchCommand } from './watch'

// The plugin validator only accepts an atom defined in the same file that reads it, so this
// repeats paneState.ts's paneAtom exactly (same address, shape and initial value).
const paneAtom = atom(
  { plugin: 'vibe-web', key: 'pane' } as const,
  { view: UNBOUND_VIEW, connected: false } as PaneState,
  { shape: 'pane-v2' },
)

const HEADERS = {
  mirror: 'Driving from Claude Code',
  informational: 'Open in the page to drive',
  'engine-run': 'Vibe-testing',
} as const

export function suiteAttention(s: PaneSuite): 'working' | 'your-turn' | 'idle' {
  // The engine decides this now (autopilot- and diagnosing-aware); trust it when present.
  if (s.attention) return s.attention
  // Fallback for an older engine that sends no attention: derive from status (not autopilot-aware).
  if (s.status === 'waiting-user' || s.status === 'waiting-approval' || s.status === 'alert' || s.testsOutdated === true) return 'your-turn'
  if (s.status === 'queued' || s.status === 'working' || s.status === 'running') return 'working'
  return 'idle'
}

// The row body, without the attention marker: the marker leads the row as its own
// (coloured) Text node, so it stays out of this string.
export function suiteLine(s: PaneSuite): string {
  const parts: string[] = [s.title, s.activity ?? s.stage ?? s.status]
  const run = s.latestRun
  if (run?.summary) parts.push(run.summary)
  else if (run && run.finished !== undefined) {
    parts.push(run.total != null ? `${run.finished}/${run.total}` : `${run.finished} done`)
  }
  if (s.percent !== undefined && Number.isFinite(s.percent)) parts.push(`${Math.round(s.percent)}%`)
  return parts.filter(p => p !== '').join(' - ')
}

// Idle (connected, nothing to show) cue. Terms fail open: only an explicit false blocks.
export function idleCue(s: { pageUrl?: string; termsAccepted?: boolean; launchedWithRequest?: boolean; stage?: PaneStage }): string {
  if (s.termsAccepted === false) {
    const base = 'Waiting for you to accept the Terms of Use in the browser'
    return s.pageUrl ? `${base}: ${s.pageUrl}` : `${base}.`
  }
  const at = s.pageUrl ? ` at ${s.pageUrl}` : ''
  // A project is already underway: never fall back to the "tell me which site" invite — say the stage.
  if (s.stage === 'scanning') return `Scanning the site now — follow along${at}, or answer at the prompt below.`
  if (s.stage === 'scanned') return `Scan done — review it and pick suites${at}, or ask me here.`
  if (s.launchedWithRequest) return "Ready — I'm working from your request. Follow along here, or answer at the prompt below."
  if (s.stage === 'before-scan') return `Ready to scan — tell me what to look at, any logins, and whether to make test data first (it changes the site — use a test copy)${at ? `, or set it up${at}` : ''}.`
  return 'Ready. Tell me which site to test (paste its URL), then what to look at, any logins, and whether to create test data first (it changes the site — use a test copy).'
}

export const STALE_BANNER = 'Vibe-testing was updated — fully quit and relaunch Claude Code to finish. /clear is not enough.'

export const registerPane = (on: On): void => {
  on('ui.render', { component: 'Pane', requestId: 'vibe-web' }, async ($, e) => {
    const { Box, Button, Text, Link } = $.ui.resolve(e)
    // Widen to PaneState: the validator types the atom from its initial value, which lacks the optional facts.
    const state: PaneState = await read($, paneAtom)
    const { view, connected, pageUrl, termsAccepted, launchedWithRequest, engineStale, everConnected } = state
    const needs: PaneNeed[] = view.needsYou
    const isEmpty = view.suites.length === 0 && needs.length === 0 && view.workingNow === 0
    // In the pre-connect gap (notably right after /clear, before the first message rebinds),
    // read the engine's own marker so we can tell "a backend is live in this folder — a message
    // reconnects it" from "no project here — start one". Only in the gap, so the hot path pays nothing.
    let engineHere = false
    if (isEmpty && !connected) {
      try {
        const cwd = await $.session.cwd()
        engineHere = cwd !== '' && (await $.fs.exists(`${cwd}/.vibe/engine.json`))
      } catch {
        engineHere = false
      }
    }
    // The pane scrolls: it draws every need and suite in full, labels fold instead of truncating, and
    // the surface windows anything taller than the pane with its own wheel/key scroll. Nothing is
    // dropped for height, so there is no row budget here.
    const warn = view.toolWarning && view.toolWarning.ok === false ? view.toolWarning : null
    const siteBugs = view.siteBugs ?? 0
    const yourTurnAny = view.suites.some(s => suiteAttention(s) === 'your-turn')
    // The pre-connect empty gap: nothing to show yet and no live connection. What fills it depends on
    // whether an engine is on disk (engineHere) and whether one was ever connected this session (everConnected).
    const emptyGap = isEmpty && !connected

    const answer = (need: PaneNeed, action: AnswerAction) =>
      answerNeed(need, action, { connected, send: sendWatchCommand, toast: t => $.ui.toast(t) })
    const buttons = (n: PaneNeed) => {
      if (!canAnswerInline(n)) return <Text dimColor>Answer in chat, or open the page</Text>
      if (n.kind === 'card') {
        return (
          <Box>
            <Button key={`${n.id}:confirm`} onPress={() => void answer(n, 'confirm')}>Yes</Button>
            <Button key={`${n.id}:cancel`} onPress={() => void answer(n, 'cancel')}>No</Button>
          </Box>
        )
      }
      return n.kind === 'approval' ? (
        <Box>
          <Button key={`${n.id}:approve`} onPress={() => void answer(n, 'approve')}>Yes</Button>
          <Button key={`${n.id}:deny`} onPress={() => void answer(n, 'deny')}>No</Button>
        </Box>
      ) : (
        <Box flexDirection="column">
          <Box>
            <Button key={`${n.id}:dismiss`} onPress={() => void answer(n, 'dismiss')}>Dismiss</Button>
            <Button key={`${n.id}:retry`} onPress={() => void answer(n, 'retry')}>Try again</Button>
          </Box>
          <Text dimColor>Open in the page to reply</Text>
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        <Text bold>{HEADERS[view.attach.mode] ?? 'Vibe-testing'}</Text>
        {view.autopilot === true && <Text dimColor>Autopilot on</Text>}
        {connected && pageUrl && <Text bold color="claude">{`Open the page: ${pageUrl}`}</Text>}
        {engineStale === true && (
          <Box borderStyle="round" borderColor="warning" paddingX={1}>
            <Text bold color="warning">{STALE_BANNER}</Text>
          </Box>
        )}
        {warn && (
          <Box flexDirection="column" borderStyle="round" borderColor="warning" paddingX={1}>
            <Text bold color="warning" wrap="truncate-end">{warn.detail}</Text>
            {warn.guide && <Text bold color="warning">Ask me to install Provengo to build test suites.</Text>}
          </Box>
        )}
        {siteBugs > 0 && (
          <Box borderStyle="round" borderColor="error" paddingX={1}>
            <Text bold color="error">There are known site bugs — ask me about them, or {pageUrl ? <Link href={`${pageUrl}/site-bugs`}>open the page</Link> : 'open the page'}.</Text>
          </Box>
        )}
        {!connected && !isEmpty && <Text dimColor>Connecting…</Text>}
        {emptyGap && engineHere && (
          <Box borderStyle="round" borderColor="warning" paddingX={1}>
            <Text bold color="warning">This folder's Vibe-testing backend is running. Send any message and I'll reconnect — or run /pvg-vibe-web.</Text>
          </Box>
        )}
        {emptyGap && !engineHere && everConnected === true && (
          <Box borderStyle="round" borderColor="warning" paddingX={1}>
            <Text bold color="warning">Engine stopped — run /pvg-vibe-web to restart.</Text>
          </Box>
        )}
        {emptyGap && !engineHere && everConnected !== true && <Text dimColor>Open a project with /pvg-vibe-web.</Text>}
        {isEmpty && connected && <Text dimColor>{idleCue({ pageUrl, termsAccepted, launchedWithRequest, stage: view.stage })}</Text>}
        {needs.length > 0 && <Text bold>Needs you</Text>}
        {e.surface === 'terminal' && needs.some(n => canAnswerInline(n)) && (
          <Text dimColor>Ctrl-X then Tab to focus a button, Enter to choose.</Text>
        )}
        {needs.map(n => (
          <Box key={n.id} flexDirection="column">
            <Text wrap="wrap">{n.label}</Text>
            {buttons(n)}
          </Box>
        ))}
        {/* No Stop button: workingNow is a bare count with no task id, so Stop stays in the page. */}
        {view.workingNow > 0 && <Text>{view.stage === 'scanning' ? 'Scanning the site now' : `${view.workingNow} running`}</Text>}
        {view.suites.length > 0 && <Text bold>Test suites:</Text>}
        {view.suites.map(s => {
          const a = suiteAttention(s)
          return (
            <Text key={s.id}>
              {a === 'your-turn' && <Text bold color="warning">your turn - </Text>}
              {a === 'working' && <Text>working - </Text>}
              {suiteLine(s)}
            </Text>
          )
        })}
        {yourTurnAny && <Text dimColor>Your turn on some suites — open the page, or ask me here.</Text>}
      </Box>
    )
  })
}
