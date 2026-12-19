import { atom, read } from 'claude-code'
import type { On } from 'claude-code'
import { UNBOUND_VIEW } from './paneState'
import type { PaneNeed, PaneState, PaneSuite } from './paneState'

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
  if (s.percent !== undefined) parts.push(`${Math.round(s.percent)}%`)
  return parts.filter(p => p !== '').join(' - ')
}

export const registerPane = (on: On): void => {
  on('ui.render', { component: 'Pane', requestId: 'vibe-web' }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const { view, connected } = await read($, paneAtom)
    const needs: PaneNeed[] = view.needsYou
    const isEmpty = view.suites.length === 0 && needs.length === 0 && view.workingNow === 0
    // Header, working line and chrome take a few rows; the rest is for the lists.
    const room = Math.max(1, (e.viewport?.rows ?? 24) - 5)
    const shownNeeds = needs.slice(0, room)
    const shownSuites = view.suites.slice(0, Math.max(1, room - shownNeeds.length))

    return (
      <Box flexDirection="column">
        <Text bold>{HEADERS[view.attach.mode] ?? 'Vibe-testing'}</Text>
        {!connected && <Text dimColor>Connecting…</Text>}
        {isEmpty && <Text dimColor>Open a project with /pvg-vibe-web.</Text>}
        {shownNeeds.length > 0 && <Text bold>Needs you</Text>}
        {shownNeeds.map(n => (
          <Text>{n.label}</Text>
        ))}
        {view.workingNow > 0 && <Text>{view.workingNow} running</Text>}
        {shownSuites.map(s => (
          <Text>{suiteLine(s)}</Text>
        ))}
      </Box>
    )
  })
}

