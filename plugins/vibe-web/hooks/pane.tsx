import { atom, read } from 'claude-code'
import type { On } from 'claude-code'
import { answerNeed, canAnswerInline } from './answers'
import type { AnswerAction } from './answers'
import { UNBOUND_VIEW } from './paneState'
import type { PaneNeed, PaneState, PaneSuite } from './paneState'
import { sendWatchCommand } from './watch'

// The plugin validator only accepts an atom defined in the same file that reads it, so this
// repeats paneState.ts's paneAtom exactly (same address, shape and initial value).
const paneAtom = atom(
  { plugin: 'vibe-web', key: 'pane' } as const,
  { view: UNBOUND_VIEW, connected: false } as PaneState,
  { shape: 'pane-v1' },
)

const HEADERS = {
  mirror: 'Driving from Claude Code',
  informational: 'Open in the page to drive',
  'engine-run': 'Vibe-testing',
} as const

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

export const registerPane = (on: On): void => {
  on('ui.render', { component: 'Pane', requestId: 'vibe-web' }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const { view, connected } = await read($, paneAtom)
    const needs: PaneNeed[] = view.needsYou
    const isEmpty = view.suites.length === 0 && needs.length === 0 && view.workingNow === 0
    // Header, working line and chrome take a few rows; the rest is for the lists.
    const room = Math.max(1, (e.viewport?.rows ?? 24) - 5)
    // Needs-you lines (plus their heading) and suite lines together stay within the room.
    const avail = room - (needs.length > 0 ? 1 : 0)
    const shownNeeds = needs.slice(0, Math.max(0, avail))
    const shownSuites = view.suites.slice(0, Math.max(0, avail - shownNeeds.length))

    const answer = (need: PaneNeed, action: AnswerAction) =>
      answerNeed(need, action, { connected, send: sendWatchCommand, toast: t => $.ui.toast(t) })
    const buttons = (n: PaneNeed) => {
      if (!canAnswerInline(n)) return <Text dimColor>Open in the page to reply</Text>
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
        {!connected && !isEmpty && <Text dimColor>Connecting…</Text>}
        {isEmpty && !connected && <Text dimColor>Open a project with /pvg-vibe-web.</Text>}
        {isEmpty && connected && <Text dimColor>No suites yet.</Text>}
        {shownNeeds.length > 0 && <Text bold>Needs you</Text>}
        {shownNeeds.map(n => (
          <Box key={n.id} flexDirection="column">
            <Text>{n.label}</Text>
            {buttons(n)}
          </Box>
        ))}
        {/* No Stop button: workingNow is a bare count with no task id, so Stop stays in the page. */}
        {view.workingNow > 0 && <Text>{view.workingNow} running</Text>}
        {shownSuites.map(s => (
          <Text key={s.id}>{suiteLine(s)}</Text>
        ))}
      </Box>
    )
  })
}





