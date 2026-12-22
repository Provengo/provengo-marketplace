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
    const { view, connected, pageUrl, termsAccepted, launchedWithRequest, engineStale } = state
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
    // Header, working line and chrome take a few rows; the rest is for the lists.
    // The Provengo notice is a two-line boxed banner (two content rows + two border rows).
    const warn = view.toolWarning && view.toolWarning.ok === false ? view.toolWarning : null
    const siteBugs = view.siteBugs ?? 0
    const yourTurnAny = view.suites.some(s => suiteAttention(s) === 'your-turn')
    const room = Math.max(1, (e.viewport?.rows ?? 24) - 5 - (engineStale === true ? 3 : 0) - (warn ? 4 : 0) - (siteBugs > 0 ? 4 : 0) - (yourTurnAny ? 1 : 0))
    // Each need draws two rows (a one-line label and its Yes/No), so reserve both: a long
    // label must never push its buttons past the pane's bottom on a short terminal.
    const NEED_ROWS = 2
    // In a terminal the buttons are reached with a focus chord, so a one-line hint sits under the
    // heading; reserve its row (only when there are needs on a terminal) so a card is never pushed off.
    const hintRow = needs.length > 0 && e.surface === 'terminal' ? 1 : 0
    const heading = (needs.length > 0 ? 1 : 0) + hintRow
    // The suite list carries its own "Test suites:" heading, so reserve a row for it whenever any suite exists.
    const suitesHeading = view.suites.length > 0 ? 1 : 0
    const shownNeeds = needs.slice(0, Math.max(0, Math.floor((room - heading) / NEED_ROWS)))
    const shownSuites = view.suites.slice(0, Math.max(0, room - heading - suitesHeading - shownNeeds.length * NEED_ROWS))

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
          <Box flexDirection="column" borderStyle="round" borderColor="error" paddingX={1}>
            <Text bold color="error">There are known site bugs — ask me about them, or open the page.</Text>
            {pageUrl && <Link href={`${pageUrl}/site-bugs`} label="Open the site bugs page" />}
          </Box>
        )}
        {!connected && !isEmpty && <Text dimColor>Connecting…</Text>}
        {isEmpty && !connected && engineHere && (
          <Box borderStyle="round" borderColor="warning" paddingX={1}>
            <Text bold color="warning">This folder's Vibe-testing backend is running. Send any message and I'll reconnect — or run /pvg-vibe-web.</Text>
          </Box>
        )}
        {isEmpty && !connected && !engineHere && <Text dimColor>Open a project with /pvg-vibe-web.</Text>}
        {isEmpty && connected && <Text dimColor>{idleCue({ pageUrl, termsAccepted, launchedWithRequest, stage: view.stage })}</Text>}
        {shownNeeds.length > 0 && <Text bold>Needs you</Text>}
        {e.surface === 'terminal' && shownNeeds.some(n => canAnswerInline(n)) && (
          <Text dimColor>Ctrl-X then Tab to focus a button, Enter to choose.</Text>
        )}
        {shownNeeds.map(n => (
          <Box key={n.id} flexDirection="column">
            <Text wrap="truncate-end">{n.label}</Text>
            {buttons(n)}
          </Box>
        ))}
        {/* No Stop button: workingNow is a bare count with no task id, so Stop stays in the page. */}
        {view.workingNow > 0 && <Text>{view.stage === 'scanning' ? 'Scanning the site now' : `${view.workingNow} running`}</Text>}
        {shownSuites.length > 0 && <Text bold>Test suites:</Text>}
        {shownSuites.map(s => {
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
