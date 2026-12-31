import type { CoreEngineInterface, Register } from 'claude-code'
import { atom, read } from 'claude-code'
import { hostArgv, isEngineStale, pageUrl, parseCheckUpdate, postEngineControl, probeHealth, readDiscovery, readRestarting, unwrapGuidance } from './lib'
import { ENGINE_PORTS, parseStopArgs, parseStopCount, stopMessage, stoppedMessage, waitUntilDown } from './stop'
import { isMainTurn, isPluginOrigin, mirrorPost } from './mirror'

import { bashTouchesEngineOwned, isEngineAgentValue, isEngineOwnedPath } from './guard'
import { cwdStateOf, ensureEngineReady, executeLaunch, executeRebind, needsReconnect, parseCommandArgs, planLaunch, reconnectPlan, replaceOldEngine, shouldRebind, startAndBind, submitRequest, shouldBrief, BRIEF_INSTRUCTION } from './launcher'
import type { LaunchSeams } from './launcher'
import { registerBand } from './band'
import { runUpdateCountdown } from './countdown'
import { registerPane, STALE_BANNER } from './pane'
import { checkPluginUpdate } from './pluginUpdate'
import { revive } from './revive'
import { probeTerms, startTermsPoll } from './terms'
import { probeAttach, startStalePoll } from './stale'
import { setActiveWatch, setPaneFacts, startWatch } from './watch'
import type { WatchHandle } from './watch'
import { UNBOUND_VIEW } from './paneState'
import type { PaneNeed, PaneState, PaneView } from './paneState'

// 0.4.0 is the first engine version shipping daemon lifecycle, mcp, watch, session binding and the mirror routes.
const MIN_ENGINE = '0.5.2'

// An engine gets 10 seconds to stop, and they stop one after the other.
const STOP_WAIT_MS = 30_000
const STOP_PROBE_MS = 3_000

const GUIDANCE = { plugin: 'vibe-web', key: 'guidance' } as const
// The project folder /pvg-vibe-web bound this session to; the mirror posts only when it is set.
const BOUND = { plugin: 'vibe-web', key: 'boundDir' } as const
const SECTION_ID = 'vibe-web:assistant'
const PENDING_SECTION_ID = 'vibe-web:pending'

// The plugin validator only accepts an atom defined in the same file that reads it, so this
// repeats paneState.ts's paneAtom exactly (same address, shape and initial value).
const paneAtom = atom(
  { plugin: 'vibe-web', key: 'pane' } as const,
  { view: UNBOUND_VIEW, connected: false } as PaneState,
  { shape: 'pane-v2' },
)

/** On the first streamed view, run `submit` once if briefing is wanted and the view has something to report. */
export function briefOnFirstState(
  briefOnOpen: boolean,
  view: Pick<PaneView, 'stage' | 'needsYou'>,
  submit: () => void,
): void {
  if (!briefOnOpen || !shouldBrief(view)) return
  submit()
}

// Each turn, surface the items currently waiting in the pane's "Needs you" so the assistant always
// knows what is pending — even cards raised in an earlier turn or session it has no history of.
export function pendingSection(needs: readonly PaneNeed[]): { id: string; text: string; scope: 'session' } | undefined {
  if (needs.length === 0) return undefined
  const lines = needs.map((n, i) => `${i + 1}. ${n.label || n.title}`).join('\n')
  return {
    id: PENDING_SECTION_ID,
    scope: 'session',
    text:
      `----- Waiting for the person -----\n` +
      `These items are shown in the pane's "Needs you" right now and are still waiting for the person. ` +
      `Do not tell the person that nothing is waiting or that there are no open questions. ` +
      `When they refer to these, or approve them (for example "yes", "do both", "go on with them"), ` +
      `resolve them as your guidance says — Confirm cards via list_pending_cards then answer_card, only on their explicit approval:\n${lines}`,
  }
}

// One live watch client per session; a second /pvg-vibe-web stops and replaces it.
let watchHandle: WatchHandle | undefined
// The terms poller lives and dies with the watch handle.
let termsPoll: { stop(): void } | undefined
let stalePoll: { stop(): void } | undefined
// The session id last reconnected/launched; guards ensureReconnected so a session binds once.
let reconnectedSessionId: string | undefined
// The in-flight reconnect: concurrent callers (session.start, the prompt.submit belt) share it, so a
// reconnect never double-starts/binds/watches. Cleared when it settles; never a permanent latch.
let reconnectInFlight: Promise<void> | null = null
// The last reconnect attempt (recorded at its START, so failures are throttled too).
let lastAttempt: { id: string; at: number } | undefined
const RECONNECT_COOLDOWN_MS = 2000
// How long a session start or prompt waits for a reconnect. One that installs an update takes longer and finishes
// in the background; it stays the one in flight until it settles, so a later prompt cannot start a second.
const RECONNECT_WAIT_MS = 20_000
const RECONNECT_TIMEOUT_MS = 11 * 60_000
// Set by /pvg-vibe-stop: the person shut the backend down on purpose, so the belt must not restart it.
let stoppedByUser = false
// The guidance last delivered as the launch turn's hidden command context; the next compose skips its section once so it is not doubled.
let inlinedGuidance: string | undefined
const TERMS_POLL_MS = 3000
// During a fleet restart the autoload waits this long at most, polling this often. Kept short because
// prompt.submit and session.start await it; a longer restart is picked up by a later prompt, which still
// sees the unexpired marker and waits again instead of launching a competitor engine.
const RESTART_WAIT_MAX_MS = 5_000
const RESTART_POLL_MS = 250
const sleepMs = (ms: number) =>
  new Promise<void>(r => (globalThis as unknown as { setTimeout(fn: () => void, ms: number): unknown }).setTimeout(() => r(), ms))

// Tolerant post to the page: any failure (no engine, rejection, non-2xx) is swallowed.
async function postMirror(
  $: Pick<CoreEngineInterface, 'http' | 'state' | 'fs'>,
  kind: 'assistant' | 'user',
  text: string,
): Promise<void> {
  try {
    const plan = mirrorPost(kind, text)
    if (!plan) return
    // Only a session that /pvg-vibe-web bound posts; never to whatever engine runs in this folder.
    const { value: dir } = await $.state.get(BOUND)
    if (!dir) return
    const found = await readDiscovery(dir, $)
    if (!found) return
    await $.http.fetch(pageUrl(found.port) + plan.path, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + found.token, 'content-type': 'application/json' },
      body: JSON.stringify(plan.body),
    })
  } catch {
    // The console keeps working when the page cannot be reached.
  }
}

// The engine seams, identical for /pvg-vibe-web (executeLaunch) and session.start (executeRebind).
// fetchGuidance unwraps the engine's { guidance } envelope so clean markdown is stored, not a JSON blob.
const platformOf = (): string =>
  (globalThis as { process?: { platform?: string } }).process?.platform ?? 'linux'

function makeSeams($: CoreEngineInterface): LaunchSeams {
  return {
    run: (argv, runEnv, timeoutMs) =>
      $.process.run(argv, { ...(runEnv ? { env: runEnv } : {}), ...(timeoutMs ? { timeoutMs } : {}) }),
    readFile: p => $.fs.read(p) as Promise<string>,
    fetchGuidance: async (url, token) => {
      const r = await $.http.fetch(url, { headers: { Authorization: `Bearer ${token}` } })
      return { ok: r.ok, status: r.status, text: unwrapGuidance(r.text) }
    },
    storeGuidance: async g => {
      await $.state.set(GUIDANCE, g)
    },
    checkUpdate: async runEnv => {
      try {
        const r = await $.process.run(hostArgv(platformOf(), ['provengo-vibe', 'check-update']), runEnv ? { env: runEnv } : undefined)
        return r.exitCode === 0 ? parseCheckUpdate(r.stdout) : null
      } catch {
        return null
      }
    },
    // A 10s pane/band countdown: resolves true (install) on timeout or any failure, false on Cancel.
    decideUpdate: latest => runUpdateCountdown($, latest),
  }
}

function tellInstalling($: CoreEngineInterface): void {
  try {
    void Promise.resolve($.ui.toast('Installing the Vibe-testing engine. This can take a few minutes.', { timeoutMs: 60_000 })).catch(() => undefined)
  } catch {
    // The install goes on without the message.
  }
}

// At session start, bring this session's project back: rebind to a live engine, or — if the folder
// holds a project but no engine is live (e.g. after a clean /pvg-vibe-stop) — autoload it by starting
// the engine and showing the pane. No browser is opened. Idempotent per session id, fail-closed, never throws.
function ensureReconnected($: CoreEngineInterface, env: Record<string, string>, own: { dir?: string; brief: boolean } = { brief: true }): Promise<void> {
  const waitFor = (p: Promise<void>) => Promise.race([p, sleepMs(RECONNECT_WAIT_MS)])
  if (reconnectInFlight) return waitFor(reconnectInFlight)
  const timerApi = globalThis as unknown as {
    setTimeout(fn: () => void, ms: number): unknown
    clearTimeout(id: unknown): void
  }
  const p: Promise<void> = reconnectOnce($, env, own).finally(() => {
    timerApi.clearTimeout(release)
    if (reconnectInFlight === p) reconnectInFlight = null
  })
  // A hung probe/start must not wedge every later prompt behind the same promise.
  const release = timerApi.setTimeout(() => {
    if (reconnectInFlight === p) reconnectInFlight = null
  }, RECONNECT_TIMEOUT_MS)
  reconnectInFlight = p
  return waitFor(p)
}

// The engine is gone when its discovery file is missing/unreadable or its health probe fails.
async function engineGone($: CoreEngineInterface, cwd: string): Promise<boolean> {
  if (!(await $.fs.exists(`${cwd}/.vibe/engine.json`))) return true
  const found = await readDiscovery(cwd, $).catch(() => null)
  if (!found) return true
  return !(await probeHealth((u) => $.http.fetch(u).then((r) => ({ ok: r.ok, status: r.status })), pageUrl(found.port)))
}

// Within the same session id (/clear keeps it) the binding is lost only when the engine is really
// gone. A watch that is still starting or in restart backoff (connected=false) is healthy: not lost.
async function bindingLost($: CoreEngineInterface, cwd: string): Promise<boolean> {
  try {
    return cwd !== '' && (await engineGone($, cwd))
  } catch {
    return false
  }
}

async function reconnectOnce($: CoreEngineInterface, env: Record<string, string>, own: { dir?: string; brief: boolean }): Promise<void> {
  try {
    const sessionId = env.CLAUDE_CODE_SESSION_ID
    const cwd = own.dir ?? env.CLAUDE_PROJECT_DIR ?? ''
    // The person stopped the backend on purpose: neither a new session id nor a lost binding restarts it.
    if (stoppedByUser || !sessionId) return
    // Throttle repeat attempts (success or failure) for the same session.
    if (lastAttempt && lastAttempt.id === sessionId && Date.now() - lastAttempt.at < RECONNECT_COOLDOWN_MS) return
    const lost = sessionId === reconnectedSessionId ? await bindingLost($, cwd) : false
    if (!needsReconnect(sessionId, reconnectedSessionId, lost)) return
    if (cwd === '') return
    lastAttempt = { id: sessionId, at: Date.now() }
    const hasProject = await $.fs.exists(`${cwd}/vibe.json`)
    // Is an engine already live for this folder?
    const hasDiscovery = hasProject && (await $.fs.exists(`${cwd}/.vibe/engine.json`))
    let found = hasDiscovery ? await readDiscovery(cwd, $).catch(() => null) : null
    let engineLive = found
      ? await probeHealth((u) => $.http.fetch(u).then((r) => ({ ok: r.ok, status: r.status })), pageUrl(found.port))
      : false
    // A fleet restart leaves a gap with no live engine; its marker says one is coming back.
    const until = hasProject && !engineLive ? await readRestarting(cwd, $, Date.now()) : null
    let plan = reconnectPlan({ hasProject, hasDiscovery: !!found, engineLive, restarting: until !== null })
    if (plan === 'none') return
    const platform =
      (globalThis as { process?: { platform?: string } }).process?.platform ??
      (/^[A-Za-z]:[\\/]/.test(cwd) ? 'win32' : 'linux')
    if (plan === 'wait' && until !== null) {
      // Wait for the relaunched engine (same port and token, so discovery is current); never start a competitor.
      const deadline = Math.min(until, Date.now() + RESTART_WAIT_MAX_MS)
      while (Date.now() < deadline && !engineLive) {
        await sleepMs(RESTART_POLL_MS)
        found = await readDiscovery(cwd, $).catch(() => null)
        engineLive = found
          ? await probeHealth((u) => $.http.fetch(u).then((r) => ({ ok: r.ok, status: r.status })), pageUrl(found.port))
          : false
      }
      // Still not back: leave it for the next prompt (the marker expires, then autoload applies).
      if (!engineLive || !found) return
      plan = 'rebind'
    }
    if (plan === 'rebind' && found) {
      if (!shouldRebind({ cwd, sessionId, hasDiscovery: true, engineLive: true })) return
      await executeRebind(makeSeams($), { projectDir: cwd, sessionId, platform, env, found })
      await attachLiveLink($, { projectDir: cwd, sessionId, env, found, launchedWithRequest: false, briefOnOpen: own.brief })
      reconnectedSessionId = sessionId
      return
    }
    // A project is on disk but no engine is live: autoload it (start + bind), then show the pane.
    // One that died a moment ago (own.dir) is started as it was: looking for updates takes longer than the start.
    const seams: LaunchSeams = own.dir === undefined ? makeSeams($) : { ...makeSeams($), checkUpdate: async () => ({ updatable: false, latest: null }) }
    if (own.dir === undefined) await replaceOldEngine(seams, { platform, env, min: MIN_ENGINE, onInstall: () => tellInstalling($) })
    const r = await startAndBind(seams, { projectDir: cwd, sessionId, platform, env })
    if (!r.found) return
    await attachLiveLink($, { projectDir: cwd, sessionId, env, found: r.found, launchedWithRequest: false, briefOnOpen: own.brief })
    reconnectedSessionId = sessionId
  } catch {
    // Fail-closed: the session continues normally.
  }
}

// Open the pane and keep a live link to the engine (a replaces-the-previous-one operation).
async function attachLiveLink(
  $: CoreEngineInterface,
  args: {
    projectDir: string
    sessionId: string | undefined
    env: Record<string, string>
    found: { port: number; token: string; version?: string } | null
    launchedWithRequest: boolean
    briefOnOpen: boolean
  },
): Promise<{ staleNow: boolean }> {
  const { projectDir, found } = args
  await $.state.set(BOUND, projectDir)
  void checkPluginUpdate($)
  watchHandle?.stop()
  termsPoll?.stop()
  termsPoll = undefined
  stalePoll?.stop()
  stalePoll = undefined
  setActiveWatch(null)
  const url = found ? pageUrl(found.port) : undefined
  await setPaneFacts($, {
    pageUrl: url,
    termsAccepted: undefined,
    launchedWithRequest: args.launchedWithRequest,
    engineStale: undefined, // every launch starts clean
    link: undefined,
  })
  let staleNow = false
  if (url && found) {
    const timerApi = globalThis as unknown as {
      setTimeout(fn: () => void, ms: number): unknown
      clearTimeout(id: unknown): void
    }
    termsPoll = startTermsPoll({
      probe: () =>
        probeTerms(async u => {
          const r = await $.http.fetch(u)
          return { ok: r.ok, status: r.status, text: r.text }
        }, url),
      onResult: accepted => void setPaneFacts($, { termsAccepted: accepted }),
      intervalMs: TERMS_POLL_MS,
      setTimeout: (fn, ms) => timerApi.setTimeout(fn, ms),
      clearTimeout: id => timerApi.clearTimeout(id),
    })
    // The attached MCP is frozen at its build; an engine newer than that needs a full restart.
    const checkStale = async (): Promise<boolean | undefined> => {
      const sessionVersion = await probeAttach(
        async (u, init) => {
          const r = await $.http.fetch(u, init)
          return { ok: r.ok, status: r.status, text: r.text }
        },
        url,
        found.token,
      )
      // Unknown (no attach data) must not decide anything either way.
      if (sessionVersion === undefined) return undefined
      // Re-read discovery: a rebuilt engine rewrites it with its new version.
      const fresh = await readDiscovery(projectDir, $).catch(() => null)
      return isEngineStale({ engineVersion: fresh?.version ?? found.version, sessionVersion })
    }
    staleNow = (await checkStale().catch(() => undefined)) === true
    await setPaneFacts($, { engineStale: staleNow })
    stalePoll = startStalePoll({
      check: checkStale,
      onResult: stale => void setPaneFacts($, { engineStale: stale }),
      intervalMs: TERMS_POLL_MS,
      setTimeout: (fn, ms) => timerApi.setTimeout(fn, ms),
      clearTimeout: id => timerApi.clearTimeout(id),
    })
  }
  let firstState = true
  // The watch shows the empty view when it loses the engine. A project that is there must not look like a new one.
  let lost = false
  const onLost = () =>
    revive({
      current: () => lost && watchHandle === handle,
      stopped: () => stoppedByUser,
      engineGone: () => engineGone($, projectDir),
      restarting: async () => (await readRestarting(projectDir, $, Date.now())) !== null,
      crashed: async () => (await $.fs.exists(`${projectDir}/vibe.json`)) && (await $.fs.exists(`${projectDir}/.vibe/engine.json`)),
      busy: () => reconnectInFlight !== null,
      reconnect: () => ensureReconnected($, args.env, { dir: projectDir, brief: false }),
      show: link => setPaneFacts($, { link }),
      sleep: sleepMs,
    }).catch(() => undefined)
  const handle: WatchHandle = startWatch($, {
    sessionId: args.sessionId,
    onState: view => {
      if (view.stage === 'none' && !lost) {
        lost = true
        void onLost()
      } else if (view.stage !== 'none' && lost) {
        lost = false
        void setPaneFacts($, { link: undefined })
      }
      if (!firstState) return
      firstState = false
      briefOnFirstState(args.briefOnOpen, view, () => {
        const defer = (globalThis as unknown as { setTimeout(fn: () => void, ms: number): unknown }).setTimeout
        defer(() => submitRequest(t => $.prompt.submit({ text: t }).then(() => undefined, () => undefined), BRIEF_INSTRUCTION), 0)
      })
    },
    // A message typed on the page: enter it in this session. It re-enters prompt.submit as
    // plugin-origin, which the mirror hook skips, so it is never echoed back to the page.
    onSubmit: async item => {
      try {
        await $.prompt.submit({ text: item.text })
      } catch {
        // A refused or failed injection must not surface as an unhandled rejection.
      }
    },
    onError: message => {
      try {
        void $.ui.toast(message)
      } catch {
        // A toast that cannot show must not break the live link.
      }
    },
  })
  watchHandle = handle
  setActiveWatch(handle)
  try {
    await $.ui.open({ id: 'vibe-web', title: 'Vibe-testing' })
  } catch {
    // The live link keeps running even if the pane could not open.
  }
  return { staleNow }
}

export const register: Register = on => {
  registerPane(on)
  registerBand(on)

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'pvg-vibe-web',
      description: 'Open Vibe-testing and let this session drive it',
    })
    await $.command.register({
      name: 'pvg-vibe-stop',
      description: 'Shut down the Vibe-testing backend',
    })
    try {
      await ensureReconnected($, await $.process.hookEnv())
    } catch {
      // Fail-closed: the session starts normally.
    }
    return next(e)
  })

  // Session teardown (exit, /clear, resume, unload): stop the pollers and the watch child, and forget
  // the reconnect so the next session start or prompt rebinds cleanly.
  on('session.end', async ($, e, next) => {
    try {
      watchHandle?.stop()
      watchHandle = undefined
      termsPoll?.stop()
      termsPoll = undefined
      stalePoll?.stop()
      stalePoll = undefined
      setActiveWatch(null)
      reconnectedSessionId = undefined
      lastAttempt = undefined
      reconnectInFlight = null
      inlinedGuidance = undefined
    } catch {
      // Teardown must never block the session from ending.
    }
    return next(e)
  })

  // Stops engines only; the watch, terms poller and MCP helper are left alone.
  on('command.run', { command: 'pvg-vibe-stop' }, async ($, e) => {
    const env = await $.process.hookEnv()
    const cwd = env.CLAUDE_PROJECT_DIR ?? ''
    const platform =
      (globalThis as { process?: { platform?: string } }).process?.platform ??
      (/^[A-Za-z]:[\\/]/.test(cwd) ? 'win32' : 'linux')
    stoppedByUser = true
    const { all, force } = parseStopArgs(e.args ?? '')
    const { value: bound } = await $.state.get(BOUND)
    const project = typeof bound === 'string' && bound !== '' ? bound : cwd
    const answers = (port: number, path: string) =>
      Promise.race([$.http.fetch(pageUrl(port) + path).then((r) => r, () => null), sleepMs(STOP_PROBE_MS).then(() => null)])
    // Which engines run now, so the reply can say when they are down.
    const own = (await readDiscovery(project, $).catch(() => null))?.port
    let ports = own === undefined ? [] : [own]
    if (all) {
      const candidates = [...new Set([...ports, ...ENGINE_PORTS])]
      const found = await Promise.all(candidates.map(async (p) => {
        const r = await answers(p, '/api/engine/info')
        try {
          return r !== null && r.ok && typeof (JSON.parse(r.text) as { pid?: unknown } | null)?.pid === 'number'
        } catch {
          return false // something else listens there
        }
      }))
      ports = candidates.filter((_, i) => found[i])
    }
    // Prefer the engine-control API; null means the engine could not be reached, so use the CLI.
    const reply = await postEngineControl($, project, { op: 'stop', all, force })
    if (reply) {
      if (reply.ok) {
        void Promise.resolve($.ui.toast('Shutting down Vibe-testing…')).catch(() => undefined)
        const left = await waitUntilDown(ports, async (p) => (await answers(p, '/api/health'))?.ok === true, sleepMs, STOP_WAIT_MS)
        return { text: stoppedMessage({ all, total: ports.length, left: left.length, project }) }
      }
      if (reply.reason === 'agents-active') return { text: stopMessage({ all, exitCode: 2, project }) }
      return { text: 'Could not shut down the backend.' }
    }
    const argv = ['provengo-vibe', 'stop', ...(all ? ['--all'] : ['--project', project]), ...(force ? ['--force'] : [])]
    try {
      const r = await $.process.run(hostArgv(platform, argv), { env })
      const count = parseStopCount(String(r.stdout ?? ''), all)
      return { text: stopMessage({ all, exitCode: r.exitCode, project, count }) }
    } catch {
      return { text: 'Could not shut down the backend.' }
    }
  })

  on('command.run', { command: 'pvg-vibe-web' }, async ($, e) => {
    const env = await $.process.hookEnv()
    const cwd = env.CLAUDE_PROJECT_DIR ?? ''

    const platform =
      (globalThis as { process?: { platform?: string } }).process?.platform ??
      (/^[A-Za-z]:[\\/]/.test(cwd) ? 'win32' : 'linux')

    // Make sure the engine is installed and current, installing or updating it if not. A dev link, or any
    // install that already meets MIN_ENGINE, reads as ready — so this never clobbers it.
    const seams = makeSeams($)
    const { readiness, note: installNote } = await ensureEngineReady(seams.run, {
      platform, env, min: MIN_ENGINE, onInstall: () => tellInstalling($),
    })

    const { directive, instruction } = parseCommandArgs(e.args ?? '')
    let cwdState: 'empty' | 'project' | 'nonempty' = 'nonempty'
    if (cwd !== '') {
      try {
        const hasVibeJson = await $.fs.exists(`${cwd}/vibe.json`)
        const entries = (await $.fs.list(cwd)).map((f) => f.name)
        cwdState = cwdStateOf(hasVibeJson, entries)
      } catch {
        cwdState = 'nonempty' // ask rather than risk polluting a folder
      }
    }

    const plan = planLaunch({
      cwd,
      sessionId: env.CLAUDE_CODE_SESSION_ID,
      engine: readiness,
      cwdState,
      directive,
      instruction,
    })
    if (plan.kind !== 'launch') return { text: installNote ? `${installNote}\n\n${plan.text}` : plan.text }
    const text = await executeLaunch(
      seams,
      { projectDir: plan.projectDir, sessionId: env.CLAUDE_CODE_SESSION_ID as string, platform, env },
    )
    // The request is the typed instruction; the pane's idle cue depends on whether there is one.
    const request = plan.instruction.trim()
    // executeLaunch returns only text, so read the port from discovery; without it, skip URL and poller.
    const found = await readDiscovery(plan.projectDir, $).catch(() => null)
    const { staleNow } = await attachLiveLink($, {
      projectDir: plan.projectDir,
      sessionId: env.CLAUDE_CODE_SESSION_ID,
      env,
      found,
      launchedWithRequest: request !== '',
      briefOnOpen: false,
    })
    reconnectedSessionId = env.CLAUDE_CODE_SESSION_ID
    stoppedByUser = false
    // A submit made inline here — while the command's own turn is still active — never starts a
    // turn: $.prompt.submit starts one only once the session is idle. Defer to a macrotask so it
    // runs after this hook returns, the same idle moment the page-message path submits from
    // (onSubmit, above). Surface a failure instead of hiding it, so a silent drop is visible.
    // The guidance executeLaunch stored rides as the command's hidden context (the person never sees it), not in the visible request.
    const { value: stored } = await $.state.get(GUIDANCE).catch(() => ({ value: undefined }))
    const guidance = typeof stored === 'string' && stored.trim() !== '' ? stored : undefined
    // Delivered as context for this turn, so the next prompt.compose must not add the same guidance again.
    const inlined = request !== '' && guidance !== undefined
    if (inlined) inlinedGuidance = guidance
    const defer = (globalThis as unknown as { setTimeout(fn: () => void, ms: number): unknown }).setTimeout
    defer(() => {
      submitRequest(
        (t) => $.prompt.submit({ text: t }).catch((err) => {
          // The command turn already carried the guidance as hidden context when command.run returned,
          // so keep the dedup set: clearing it would make the next compose deliver the guidance twice.
          void $.ui.toast(`vibe-web: couldn't start working on your request — ${String(err)}`)
        }),
        request,
      )
    }, 0)
    const launched = staleNow ? `${STALE_BANNER}\n\n${text}` : text
    return {
      text: installNote ? `${installNote}\n\n${launched}` : launched,
      // Empty request: nothing is driven this turn, so compose delivers the guidance on the person's next prompt.
      context: inlined ? [guidance] : undefined,
    }
  })

  on('turn.complete', async ($, e, next) => {
    const out = await next(e)
    if (isMainTurn(e)) void postMirror($, 'assistant', e.answer)
    return out
  })

  // The same hook also carries the /clear reconnect belt (an event allows one unmatched hook).
  on('prompt.submit', async ($, e, next) => {
    try {
      await ensureReconnected($, await $.process.hookEnv())
    } catch {
      // Never block the prompt: fall through to next(e) unchanged.
    }
    if (!isPluginOrigin(e)) void postMirror($, 'user', e.text)
    return next(e)
  })

  on('prompt.compose', async ($, e, next) => {
    const out = await next(e)
    const sections = [...out.sections]
    const { value } = await $.state.get(GUIDANCE)
    if (typeof value === 'string' && value.trim() !== '') {
      // The launch command already carried this guidance as hidden context: skip the section once.
      // Live-verify caveat: if the host also composes for the command turn itself (before the deferred
      // submit), that compose consumes this one-shot skip; not testable in the harness, covered by the restart test.
      if (inlinedGuidance !== undefined && inlinedGuidance === value) inlinedGuidance = undefined
      else sections.push({ id: SECTION_ID, text: value, scope: 'session' as const })
    }
    try {
      const state = await read($, paneAtom)
      const pending = pendingSection(state.view.needsYou)
      if (pending) sections.push(pending)
    } catch {
      // Pending-items awareness is best-effort; never block prompt composition.
    }
    return { sections }
  })

  // Fail-closed guard: the session must not write the engine-owned project files directly.
  // The engine's own agents run --restricted (no user plugins); the VIBE_HOOK_URL check is a second layer.
  const blocked = (name: string) => ({
    deny:
      `${name}: those project files belong to Vibe-testing and can't be touched directly. ` +
      `Make the change through Vibe-testing in the page instead.`,
  })
  const failed = (name: string) => ({
    deny: `${name}: the project-file check could not run, so this change was stopped. Make it through Vibe-testing instead.`,
  })

  on('tool.call', { tool: 'Edit' }, async ($, e, next) => {
    if (isEngineAgentValue(await $.env.get('VIBE_HOOK_URL'))) return next(e)
    const dir = await $.env.get('CLAUDE_PROJECT_DIR')
    return isEngineOwnedPath(dir, e.file_path) ? blocked($.plugin.name) : next(e)
  }).catch(($, e, next) => (next.called ? next(e) : failed($.plugin.name)))

  on('tool.call', { tool: 'Write' }, async ($, e, next) => {
    if (isEngineAgentValue(await $.env.get('VIBE_HOOK_URL'))) return next(e)
    const dir = await $.env.get('CLAUDE_PROJECT_DIR')
    return isEngineOwnedPath(dir, e.file_path) ? blocked($.plugin.name) : next(e)
  }).catch(($, e, next) => (next.called ? next(e) : failed($.plugin.name)))

  on('tool.call', { tool: 'NotebookEdit' }, async ($, e, next) => {
    if (isEngineAgentValue(await $.env.get('VIBE_HOOK_URL'))) return next(e)
    const dir = await $.env.get('CLAUDE_PROJECT_DIR')
    return isEngineOwnedPath(dir, e.notebook_path) ? blocked($.plugin.name) : next(e)
  }).catch(($, e, next) => (next.called ? next(e) : failed($.plugin.name)))

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    if (isEngineAgentValue(await $.env.get('VIBE_HOOK_URL'))) return next(e)
    const dir = await $.env.get('CLAUDE_PROJECT_DIR')
    return bashTouchesEngineOwned(dir, e.command) ? blocked($.plugin.name) : next(e)
  }).catch(($, e, next) => (next.called ? next(e) : failed($.plugin.name)))

  // Same guard for PowerShell (this host's default shell); `command` is cast because PowerShell
  // is not in the tool-name type union, and defaults to '' so a missing command just falls through.
  on('tool.call', { tool: 'PowerShell' }, async ($, e, next) => {
    if (isEngineAgentValue(await $.env.get('VIBE_HOOK_URL'))) return next(e)
    const dir = await $.env.get('CLAUDE_PROJECT_DIR')
    const command = (e as { command?: string }).command ?? ''
    return bashTouchesEngineOwned(dir, command) ? blocked($.plugin.name) : next(e)
  }).catch(($, e, next) => (next.called ? next(e) : failed($.plugin.name)))
}
