import { atom, read, update } from 'claude-code'
import { cancelUpdateCountdown } from './countdown'
import type { On } from 'claude-code'
import { answerNeed, askInChatText, canAnswerInline, CANT_REACH, openPage } from './answers'
import type { AnswerAction } from './answers'
import { postEngineControl } from './lib'
import { UNBOUND_VIEW } from './paneState'
import type { PaneNeed, PaneStage, PaneState, PaneSuite } from './paneState'
import { armRestartExpiry, sendWatchCommand } from './watch'
import { notePaneDrawn } from './paneSurfaces'
import { installPluginUpdate, UPDATE_COMMANDS } from './pluginUpdate'

// The plugin validator only accepts an atom defined in the same file that reads it, so this
// repeats paneState.ts's paneAtom exactly (same address, shape and initial value).
const paneAtom = atom(
  { plugin: 'vibe-web', key: 'pane' } as const,
  { view: UNBOUND_VIEW, connected: false } as PaneState,
  { shape: 'pane-v2' },
)

// The project folder /pvg-vibe-web bound this session to (same address register.tsx writes).
const BOUND = { plugin: 'vibe-web', key: 'boundDir' } as const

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

export const countdownLine = (c: { version: string; secondsLeft: number }): string =>
  `Updating Vibe-testing to ${c.version} in ${c.secondsLeft}s - press Cancel to keep the current version.`

export const linkLine = (link: NonNullable<PaneState['link']>): string =>
  link === 'reconnecting'
    ? 'Vibe-testing is not running right now. Reconnecting to this project…'
    : link === 'stopped'
      ? 'Engine stopped — run /pvg-vibe-web to restart.'
      : 'Vibe-testing stopped and could not be started again. Run /pvg-vibe-web to try once more.'

export const STALE_BANNER = 'Vibe-testing was updated — fully quit and relaunch Claude Code to finish. /clear is not enough.'

const platformNow = (): string => (globalThis as { process?: { platform?: string } }).process?.platform ?? 'linux'

export const pluginLine = (p: NonNullable<PaneState['pluginUpdate']>): string => {
  if (p.phase === 'updating') return `Updating the plugin to version ${p.version}…`
  if (p.phase === 'done') return `The plugin was updated to version ${p.version}. Fully quit and reopen Claude Code to use it.`
  if (p.phase === 'failed') return `The plugin could not be updated. Run these in a terminal: ${UPDATE_COMMANDS.map(c => c.join(' ')).join(', then ')}`
  return `Plugin update available (version ${p.version})`
}

export const registerPane = (on: On): void => {
  on('ui.render', { component: 'Pane', requestId: 'vibe-web' }, async ($, e) => {
    const { Box, Button, Text, Link } = $.ui.resolve(e)
    // First draw on this surface: the band there may have drawn the same cards already, so redraw it.
    if (notePaneDrawn(e.surface) && e.surface !== 'terminal') $.ui.invalidate('ui.render')
    // Widen to PaneState: the validator types the atom from its initial value, which lacks the optional facts.
    const state: PaneState = await read($, paneAtom)
    const { view, connected, pageUrl, termsAccepted, launchedWithRequest, engineStale, everConnected, link } = state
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
    const plugin = state.pluginUpdate
    const yourTurnAny = view.suites.some(s => suiteAttention(s) === 'your-turn')
    // The pre-connect empty gap: nothing to show yet and no live connection. What fills it depends on
    // whether an engine is on disk (engineHere) and whether one was ever connected this session (everConnected).
    const emptyGap = isEmpty && !connected

    const answer = (need: PaneNeed, action: AnswerAction) =>
      answerNeed(need, action, { connected, send: sendWatchCommand, toast: t => $.ui.toast(t) })
    const openInBrowser = (path?: string) =>
      void openPage(path, { connected, send: sendWatchCommand, toast: t => $.ui.toast(t) })
    const askInChat = (need: PaneNeed) =>
      void $.prompt.submit({ text: askInChatText(need) }).catch(() => $.ui.toast('Type your answer in the chat.')).catch(() => undefined)
    // "Restart to update": one engine-control call for every engine on this machine. Without force the
    // engine refuses while agents are working, and the pane then asks before ending that work.
    const restartForUpdate = async (force: boolean): Promise<void> => {
      try {
        const cwd = await $.session.cwd()
        const { value: bound } = await $.state.get(BOUND)
        const dir = typeof bound === 'string' && bound !== '' ? bound : cwd
        const body = force ? { op: 'restart' as const, all: true, force: true } : { op: 'restart' as const, all: true }
        const r = dir === '' ? null : await postEngineControl($, dir, body)
        if (!r) {
          await $.ui.toast(CANT_REACH)
          return
        }
        if (r.ok) {
          const since = Date.now()
          await update($, paneAtom, (s: PaneState) => ({ ...s, updateRestart: { phase: 'restarting' as const, since } }))
          armRestartExpiry(since)
        }
        else if (r.reason === 'agents-active') {
          await update($, paneAtom, (s: PaneState) => ({ ...s, updateRestart: { phase: 'agents-active' as const, count: r.count ?? 0 } }))
        } else await $.ui.toast(CANT_REACH)
      } catch {
        try {
          await $.ui.toast(CANT_REACH)
        } catch {
          // Nothing more to do.
        }
      }
    }
    const dismissRestart = () =>
      void update($, paneAtom, (s: PaneState) => {
        const { updateRestart, ...rest } = s
        return rest
      }).catch(() => undefined)
    const updateNote = (u: { version: string }) => {
      const phase = state.updateRestart
      return (
        <Box flexDirection="column" borderStyle="round" borderColor="warning" paddingX={1}>
          <Text bold color="warning">{`Update available (version ${u.version})`}</Text>
          {phase === undefined && (
            <Box flexDirection="column">
              <Text dimColor wrap="wrap">Restarting stops every Vibe-testing engine on this machine, installs the update, and starts them again.</Text>
              <Button key="update:restart" onPress={() => void restartForUpdate(false)}>Restart to update</Button>
            </Box>
          )}
          {phase?.phase === 'restarting' && <Text>Updating and restarting…</Text>}
          {phase?.phase === 'agents-active' && (
            <Box flexDirection="column">
              <Text bold color="error" wrap="wrap">
                {`${phase.count === 1 ? '1 agent is' : `${phase.count} agents are`} still working; restarting now will stop ${phase.count === 1 ? 'it' : 'them'}.`}
              </Text>
              <Box>
                <Button key="update:force" onPress={() => void restartForUpdate(true)}>Restart anyway</Button>
                <Button key="update:cancel" onPress={dismissRestart}>Not now</Button>
              </Box>
            </Box>
          )}
        </Box>
      )
    }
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

    return (
      <Box flexDirection="column">
        <Text bold>{HEADERS[view.attach.mode] ?? 'Vibe-testing'}</Text>
        {view.autopilot === true && <Text dimColor>Autopilot on</Text>}
        {connected && pageUrl && !link && (
          <Box>
            <Button key="page:open" onPress={() => openInBrowser()}>Open the page</Button>
            <Text dimColor>{` ${pageUrl}`}</Text>
          </Box>
        )}
        {engineStale === true && (
          <Box borderStyle="round" borderColor="warning" paddingX={1}>
            <Text bold color="warning">{STALE_BANNER}</Text>
          </Box>
        )}
        {state.updateCountdown && (
          <Box flexDirection="column" borderStyle="round" borderColor="warning" paddingX={1}>
            <Text bold color="warning" wrap="wrap">{countdownLine(state.updateCountdown)}</Text>
            <Button key="countdown:cancel" onPress={() => cancelUpdateCountdown()}>Cancel</Button>
          </Box>
        )}
        {view.update && updateNote(view.update)}
        {plugin && (
          <Box flexDirection="column" borderStyle="round" borderColor="warning" paddingX={1}>
            <Text bold color="warning" wrap="wrap">{pluginLine(plugin)}</Text>
            {plugin.phase === 'offer' && (
              <Button key="plugin:update" onPress={() => void installPluginUpdate($, plugin.version, platformNow())}>Update the plugin</Button>
            )}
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
            <Text bold color="error">There are known site bugs — ask me about them, or {pageUrl && e.surface === 'terminal' ? <Link href={`${pageUrl}/site-bugs`}>open the page</Link> : 'open the page'}.</Text>
            {connected && pageUrl && e.surface !== 'terminal' && <Button key="page:site-bugs" onPress={() => openInBrowser('/site-bugs')}>Open the site bugs</Button>}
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
        {isEmpty && connected && link && (
          <Box borderStyle="round" borderColor="warning" paddingX={1}>
            <Text bold color="warning" wrap="wrap">{linkLine(link)}</Text>
          </Box>
        )}
        {isEmpty && connected && !link && <Text dimColor>{idleCue({ pageUrl, termsAccepted, launchedWithRequest, stage: view.stage })}</Text>}
        {needs.length > 0 && <Text bold>Needs you</Text>}
        {e.surface === 'terminal' && needs.some(n => canAnswerInline(n)) && (
          <Text dimColor>Ctrl-X then Tab to focus a button, Enter to choose.</Text>
        )}
        {needs.map(n => (
          <Box key={n.id} flexDirection="column">
            <Text wrap="wrap">{n.label}</Text>
            {n.detail !== undefined && <Text dimColor wrap="wrap">{n.detail}</Text>}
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
