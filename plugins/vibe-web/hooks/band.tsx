import { atom, read } from 'claude-code'
import type { On } from 'claude-code'
import { answerNeed, askInChatText, canAnswerInline, openPage } from './answers'
import type { AnswerAction } from './answers'
import { UNBOUND_VIEW } from './paneState'
import type { PaneNeed, PaneState } from './paneState'
import { sendWatchCommand } from './watch'
import { cancelUpdateCountdown } from './countdown'
import { countdownLine, linkLine } from './pane'
import { paneShownOn } from './paneSurfaces'

// The plugin validator only accepts an atom defined in the same file that reads it, so this
// repeats paneState.ts's paneAtom exactly (same address, shape and initial value).
const paneAtom = atom(
  { plugin: 'vibe-web', key: 'pane' } as const,
  { view: UNBOUND_VIEW, connected: false } as PaneState,
  { shape: 'pane-v2' },
)

// At most this many pending items draw in the band; the rest are a "+N more" line.
const K = 3

// Mirrors pane.tsx's HEADERS: on a narrow phone no pane docks, so the band carries the same
// "what is driving this" header and page link that the pane shows when connected.
const HEADERS: Record<string, string> = {
  mirror: 'Driving from Claude Code',
  informational: 'Open in the page to drive',
  'engine-run': 'Vibe-testing',
}

// The needs-you band above the prompt. It draws on every surface, including the mobile app, which
// docks no pane. It is quiet (adds no row) when nothing is pending or a survey holds the band.
export const registerBand = (on: On): void => {
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const state: PaneState = await read($, paneAtom)
    const needs: PaneNeed[] = state.view.needsYou
    const warn = state.view.toolWarning && state.view.toolWarning.ok === false ? state.view.toolWarning : null
    // When a surface actually draws the pane it carries everything — header, page link, Provengo
    // banner, reconnect cue AND the pending needs with their buttons — so the band stays quiet, to
    // avoid showing the same cards twice. On a narrow phone the pane waits undrawn (isPlaced false),
    // so the band carries the whole view itself. isPlaced is session-wide, so a desktop or phone
    // following a terminal session is checked for itself (paneSurfaces.ts).
    let panePlaced = false
    try {
      panePlaced = paneShownOn(e.surface, (await $.ui.panes()).some(p => p.id === 'vibe-web' && p.isPlaced))
    } catch {
      panePlaced = false
    }
    const showPaneLike = !panePlaced
    // Pre-connect gap (notably right after /clear, before the first message rebinds): if a backend is
    // live in this folder, invite a message to reconnect. Probe only when we'd draw the cue (pane not
    // placed) and only in the gap, so the common path does no I/O.
    let engineHere = false
    if (showPaneLike && !state.connected && needs.length === 0 && !e.props.hasSurvey) {
      try {
        const cwd = await $.session.cwd()
        engineHere = cwd !== '' && (await $.fs.exists(`${cwd}/.vibe/engine.json`))
      } catch {
        engineHere = false
      }
    }
    const siteBugs = state.view.siteBugs ?? 0
    const drawWarn = showPaneLike && !!warn
    const drawSiteBugs = showPaneLike && siteBugs > 0
    const drawReconnect = showPaneLike && engineHere
    const link = showPaneLike && state.connected ? state.link : undefined
    const drawHeader = showPaneLike && state.connected && !link
    // A survey owns the band; otherwise draw only when we have something to say.
    if (e.props.hasSurvey) return next(e)
    // The pane is drawn: it already carries the needs (and everything else), so the band stays quiet
    // rather than repeat the same cards above the prompt.
    if (panePlaced) return next(e)
    const countdown = state.updateCountdown ?? null
    if (needs.length === 0 && !drawWarn && !drawSiteBugs && !drawReconnect && !countdown && !link) return next(e)

    const { Box, Button, Text, Link } = $.ui.resolve(e)
    const answer = (need: PaneNeed, action: AnswerAction) =>
      answerNeed(need, action, { connected: state.connected, send: sendWatchCommand, toast: t => $.ui.toast(t) })
    const openInBrowser = (path?: string) =>
      void openPage(path, { connected: state.connected, send: sendWatchCommand, toast: t => $.ui.toast(t) })
    const askInChat = (need: PaneNeed) =>
      void $.prompt.submit({ text: askInChatText(need) }).catch(() => $.ui.toast('Type your answer in the chat.')).catch(() => undefined)
    // Same per-kind buttons as the pane's.
    const buttons = (n: PaneNeed) => {
      if (!canAnswerInline(n)) return <Button key={`${n.id}:chat`} onPress={() => askInChat(n)}>Answer in chat</Button>
      if (n.kind === 'alert' && n.answers) {
        const { retry, dismiss, chat } = n.answers
        return (
          <Box>
            {retry !== undefined && <Button key={`${n.id}:retry`} onPress={() => void answer(n, 'retry')}>{retry}</Button>}
            {chat && <Button key={`${n.id}:chat`} onPress={() => askInChat(n)}>Answer in chat</Button>}
            {dismiss !== undefined && <Button key={`${n.id}:dismiss`} onPress={() => void answer(n, 'dismiss')}>{dismiss}</Button>}
          </Box>
        )
      }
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

    const header = HEADERS[state.view.attach.mode] ?? 'Vibe-testing'
    return (
      <Box flexDirection="column">
        {countdown && (
          <Box flexDirection="column" borderStyle="round" borderColor="warning" paddingX={1}>
            <Text bold color="warning" wrap="wrap">{countdownLine(countdown)}</Text>
            <Button key="countdown:cancel" onPress={() => cancelUpdateCountdown()}>Cancel</Button>
          </Box>
        )}
        {drawHeader && <Text bold>{header}</Text>}
        {drawHeader && state.pageUrl && (
          <Box>
            <Button key="page:open" onPress={() => openInBrowser()}>Open the page</Button>
            <Text dimColor wrap="truncate-end">{` ${state.pageUrl}`}</Text>
          </Box>
        )}
        {showPaneLike && warn && (
          <Box flexDirection="column" borderStyle="round" borderColor="warning" paddingX={1}>
            <Text bold color="warning" wrap="truncate-end">{warn.detail}</Text>
            {warn.guide && <Text bold color="warning">Ask me to install Provengo to build test suites.</Text>}
          </Box>
        )}
        {drawSiteBugs && (
          <Box flexDirection="column" borderStyle="round" borderColor="error" paddingX={1}>
            <Text bold color="error">There are known site bugs — ask me about them, or {state.pageUrl && e.surface === 'terminal' ? <Link href={`${state.pageUrl}/site-bugs`}>open the page</Link> : 'open the page'}.</Text>
            {state.connected && state.pageUrl && e.surface !== 'terminal' && <Button key="page:site-bugs" onPress={() => openInBrowser('/site-bugs')}>Open the site bugs</Button>}
          </Box>
        )}
        {link && (
          <Box borderStyle="round" borderColor="warning" paddingX={1}>
            <Text bold color="warning" wrap="wrap">{linkLine(link)}</Text>
          </Box>
        )}
        {drawReconnect && (
          <Box borderStyle="round" borderColor="warning" paddingX={1}>
            <Text bold color="warning">This folder's Vibe-testing backend is running. Send any message and I'll reconnect — or run /pvg-vibe-web.</Text>
          </Box>
        )}
        {needs.slice(0, K).map(n => (
          <Box key={n.id} flexDirection="column">
            <Text wrap="wrap">{n.label}</Text>
            {buttons(n)}
          </Box>
        ))}
        {needs.length > K && <Text dimColor>{`+${needs.length - K} more`}</Text>}
      </Box>
    )
  })
}
