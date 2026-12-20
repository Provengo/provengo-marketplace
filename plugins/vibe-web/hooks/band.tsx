import { atom, read } from 'claude-code'
import type { On } from 'claude-code'
import { answerNeed, canAnswerInline } from './answers'
import type { AnswerAction } from './answers'
import { UNBOUND_VIEW } from './paneState'
import type { PaneNeed, PaneState } from './paneState'
import { sendWatchCommand } from './watch'

// The plugin validator only accepts an atom defined in the same file that reads it, so this
// repeats paneState.ts's paneAtom exactly (same address, shape and initial value).
const paneAtom = atom(
  { plugin: 'vibe-web', key: 'pane' } as const,
  { view: UNBOUND_VIEW, connected: false } as PaneState,
  { shape: 'pane-v2' },
)

// At most this many pending items draw in the band; the rest are a "+N more" line.
const K = 3

// The needs-you band above the prompt. It draws on every surface, including the mobile app, which
// docks no pane. It is quiet (adds no row) when nothing is pending or a survey holds the band.
export const registerBand = (on: On): void => {
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const state: PaneState = await read($, paneAtom)
    const needs: PaneNeed[] = state.view.needsYou
    if (e.props.hasSurvey || needs.length === 0) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)
    const answer = (need: PaneNeed, action: AnswerAction) =>
      answerNeed(need, action, { connected: state.connected, send: sendWatchCommand, toast: t => $.ui.toast(t) })
    // Same per-kind buttons as the pane's.
    const buttons = (n: PaneNeed) => {
      if (!canAnswerInline(n)) return <Text dimColor>Open in the page to reply</Text>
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
        {needs.slice(0, K).map(n => (
          <Box key={n.id} flexDirection="column">
            <Text wrap="truncate-end">{n.label}</Text>
            {buttons(n)}
          </Box>
        ))}
        {needs.length > K && <Text dimColor>{`+${needs.length - K} more`}</Text>}
      </Box>
    )
  })
}
