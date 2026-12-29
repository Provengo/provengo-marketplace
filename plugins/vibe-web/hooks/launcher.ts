// The /pvg-vibe-web launcher: a pure planner plus the ordered orchestration over injected seams.
import { engineReadiness, hostArgv, isNpmLsJson, osOpenArgv, pageUrl, parseDiscovery, parseGlobalEngineVersion } from './lib'
import type { PaneView } from './paneState'

/** True when the first streamed view has something worth a status briefing. */
export function shouldBrief(view: Pick<PaneView, 'stage' | 'needsYou'>): boolean {
  return view.stage === 'scanned' || view.stage === 'suites' || view.needsYou.length > 0
}

/** The short opening ask the plugin submits on first open of an existing project. */
export const BRIEF_INSTRUCTION =
  'Give me a short status briefing of this project: the stage, the suggested test suites, anything waiting on me, and the next step.'

export type LaunchPlan =
  | { kind: 'guide-install'; text: string }
  | { kind: 'no-session'; text: string }
  | { kind: 'no-project'; text: string }
  | { kind: 'ask-folder'; text: string }
  | { kind: 'launch'; projectDir: string; instruction: string }

export type FolderDirective = { kind: 'here' } | { kind: 'subfolder'; name: string } | null

// Splits what was typed after the command into an optional folder directive and the request.
export function parseCommandArgs(raw: string): { directive: FolderDirective; instruction: string } {
  const trimmed = raw.trim()
  const m = /^(\S+)(?:\s+([\s\S]*))?$/.exec(trimmed)
  if (!m) return { directive: null, instruction: raw }
  const token = m[1] as string
  const rest = (m[2] ?? '').trim()
  if (token.toLowerCase() === 'here') return { directive: { kind: 'here' }, instruction: rest }
  if (token.startsWith('./') || token.startsWith('.\\')) {
    const name = token.slice(2)
    if (name !== '' && name !== '.' && name !== '..' && /^[A-Za-z0-9._-]+$/.test(name) && !name.includes('..')) {
      return { directive: { kind: 'subfolder', name }, instruction: rest }
    }
  }
  return { directive: null, instruction: raw }
}

export function planLaunch(input: {
  cwd: string
  sessionId?: string
  engine: { ready: boolean; guidance?: string }
  cwdState: 'empty' | 'project' | 'nonempty'
  directive: FolderDirective
  instruction: string
}): LaunchPlan {
  if (!input.engine.ready) {
    return {
      kind: 'guide-install',
      text:
        input.engine.guidance ??
        'The Vibe-testing engine is not ready. Install it with: npm install -g @achiyae/vibe-testing - then run /pvg-vibe-web again.',
    }
  }
  if (input.sessionId === undefined || input.sessionId === '') {
    return {
      kind: 'no-session',
      text: 'Could not tell which Claude Code session this is, so Vibe-testing was not started. Restart Claude Code and run /pvg-vibe-web again.',
    }
  }
  if (input.cwd === '') {
    return {
      kind: 'no-project',
      text: 'Could not tell which project folder this is. Run claude inside your project folder, then run /pvg-vibe-web again.',
    }
  }
  const { cwd, directive, instruction } = input
  if (directive?.kind === 'subfolder') {
    return { kind: 'launch', projectDir: `${cwd}/${directive.name}`, instruction }
  }
  if (directive?.kind === 'here' || input.cwdState !== 'nonempty') {
    return { kind: 'launch', projectDir: cwd, instruction }
  }
  return {
    kind: 'ask-folder',
    text: "This folder isn't empty, so I didn't create a project here. Re-run `/pvg-vibe-web here <your request>` to use this folder anyway, or `/pvg-vibe-web ./<name> <your request>` to put the project in a new subfolder.",
  }
}

export type LaunchSeams = {
  run: (
    argv: readonly string[],
    env?: Record<string, string>,
    timeoutMs?: number,
  ) => Promise<{ exitCode: number; stdout: string; stderr: string }>
  readFile: (path: string) => Promise<string>
  fetchGuidance: (
    url: string,
    token: string,
  ) => Promise<{ ok: boolean; status: number; text: string }>
  storeGuidance: (text: string) => Promise<void>
  // null = unknown (old engine / error). updatable:true means a newer engine can be installed at start.
  checkUpdate: (env?: Record<string, string>) => Promise<{ updatable: boolean; latest: string | null } | null>
  // true = install the update, false = keep the current engine.
  decideUpdate: (latest: string) => Promise<boolean>
}

const fail = (what: string, r: { stderr: string }) =>
  `${what}${r.stderr.trim() ? ` (${r.stderr.trim().split('\n')[0]})` : ''}`

const GUIDANCE_NOTE = ' The working instructions could not be loaded this time, so you may need to explain the task more fully.'

// Idle grace before an abandoned engine closes itself. Matches the engine's daemon.ts
// `IDLE_GRACE_MS = 25 * 60_000`.
const IDLE_GRACE_MS = 1_500_000

// A command run by a plugin is killed after 30 seconds unless it asks for longer, and an npm install of the
// engine takes a minute or more. Ten minutes is the most the host allows.
export const INSTALL_TIMEOUT_MS = 600_000
const START_TIMEOUT_MS = 60_000

/**
 * Starts a (possibly stopped) project's engine and binds this session to it, loading the project
 * already on disk. Shared by /pvg-vibe-web (executeLaunch) and session-start autoload. Order:
 * clear guidance -> start -> read discovery -> bind -> fetch+store guidance. Never opens the
 * browser page and never throws; on failure returns `{ found: null, error }`.
 */
export async function startAndBind(
  seams: LaunchSeams,
  args: { projectDir: string; sessionId: string; platform: string; env: Record<string, string> },
): Promise<{ found: { port: number; token: string } | null; error?: string; guidanceNote: string }> {
  const { projectDir, sessionId, platform, env } = args
  // Clear first so a failed relaunch cannot leave stale guidance injected.
  try {
    await seams.storeGuidance('')
  } catch {
    // best-effort: a failed clear must not abort the launch
  }
  // Decide the engine's self-update flag up front: a null return (old engine / undetermined) -> neither
  // (an old engine self-updates silently); not updatable or cancelled -> keep current; install -> install
  // without the engine's own countdown. A THROW from checkUpdate or decideUpdate -> keep current
  // (--no-self-update): safe, and avoids a double prompt (engine countdown after ours) or a surprise install.
  let updateFlag: string[] = []
  try {
    const u = await seams.checkUpdate(env)
    if (u) {
      const install = u.updatable && (await seams.decideUpdate(u.latest ?? ''))
      updateFlag = [install ? '--update-no-prompt' : '--no-self-update']
    }
  } catch {
    updateFlag = ['--no-self-update']
  }
  // A spawn rejection (command cannot start) lands on the same plain message as a non-zero exit.
  let started: { exitCode: number; stdout: string; stderr: string }
  try {
    started = await seams.run(
      hostArgv(platform, [
        'provengo-vibe', 'start', '--detach', '--no-open', '--idle', String(IDLE_GRACE_MS), '--project', projectDir,
        ...updateFlag,
      ]),
      env,
      updateFlag.includes('--no-self-update') ? START_TIMEOUT_MS : INSTALL_TIMEOUT_MS,
    )
  } catch {
    return { found: null, error: `Vibe-testing could not start. ${fail('Nothing was changed.', { stderr: '' })}`, guidanceNote: '' }
  }
  if (started.exitCode !== 0) {
    return { found: null, error: `Vibe-testing could not start. ${fail('Nothing was changed.', started)}`, guidanceNote: '' }
  }

  let found: { port: number; token: string } | null = null
  try {
    found = parseDiscovery(await seams.readFile(`${projectDir}/.vibe/engine.json`))
  } catch {
    found = null
  }
  if (!found) {
    return { found: null, error: 'Vibe-testing started, but its connection details could not be read, so this session was not connected. Run /pvg-vibe-web again.', guidanceNote: '' }
  }
  const { port, token } = found

  let bound: { exitCode: number; stdout: string; stderr: string }
  try {
    bound = await seams.run(
      hostArgv(platform, ['provengo-vibe', 'bind', '--session', sessionId, '--project', projectDir]),
      env,
    )
  } catch {
    bound = { exitCode: 1, stdout: '', stderr: '' }
  }
  if (bound.exitCode !== 0) {
    return { found: null, error: `Vibe-testing started, but this session could not be connected to it. ${fail('Run /pvg-vibe-web again.', bound)}`, guidanceNote: '' }
  }

  let guidanceNote = ''
  try {
    const g = await seams.fetchGuidance(`${pageUrl(port)}/api/session/guidance`, token)
    if (g.ok && g.text.trim() !== '') await seams.storeGuidance(g.text)
    else guidanceNote = GUIDANCE_NOTE
  } catch {
    guidanceNote = GUIDANCE_NOTE
  }
  return { found, guidanceNote }
}

// Runs a `launch` plan: start+bind (startAndBind), then open the browser page and compose the message.
export async function executeLaunch(
  seams: LaunchSeams,
  args: { projectDir: string; sessionId: string; platform: string; env: Record<string, string> },
): Promise<string> {
  const r = await startAndBind(seams, args)
  if (!r.found) return r.error ?? 'Vibe-testing could not start. Nothing was changed.'
  const { port } = r.found

  let opened = true
  try {
    const o = await seams.run(osOpenArgv(pageUrl(port), args.platform))
    opened = o.exitCode === 0
  } catch {
    opened = false
  }
  const where = opened
    ? `The Vibe-testing page is open at ${pageUrl(port)}`
    : `Open the Vibe-testing page at ${pageUrl(port)}`
  return `Vibe-testing is running. ${where}. You can drive it from here by talking to me, or from the page. If you clear the conversation or resume an older one, restart Claude Code and run /pvg-vibe-web again.${r.guidanceNote}`
}

export type EngineProbe = { kind: 'checked'; lsOutput: string } | { kind: 'probe-failed' }

// Turns the result of `npm ls -g ... --json` into readiness. A package that is not listed is
// "not installed"; only an npm that could not run (or printed no JSON) is a probe failure.
export function readinessFromProbe(
  probe: EngineProbe,
  min: string,
): { ready: boolean; guidance?: string } {
  if (probe.kind === 'probe-failed' || !isNpmLsJson(probe.lsOutput)) {
    return {
      ready: false,
      guidance:
        "Couldn't check the Vibe-testing engine - is npm on your PATH? Fix that, then run /pvg-vibe-web again.",
    }
  }
  return engineReadiness({ installedVersion: parseGlobalEngineVersion(probe.lsOutput) }, min)
}

export function npmLsArgv(platform: string): string[] {
  return hostArgv(platform, ['npm', 'ls', '-g', '@achiyae/vibe-testing', '--json', '--depth=0'])
}

export function npmInstallArgv(platform: string): string[] {
  return hostArgv(platform, ['npm', 'install', '-g', '@achiyae/vibe-testing@latest'])
}

// The engine's package name up to 0.5.4. Both packages own the provengo-vibe command, so npm refuses (EEXIST) to install
// the new one over it unless forced.
const OLD_PACKAGE = '@provengo/vibe-testing'

async function hasOldPackage(run: RunCommand, platform: string, env: Record<string, string>): Promise<boolean> {
  try {
    const r = await run(hostArgv(platform, ['npm', 'ls', '-g', OLD_PACKAGE, '--json', '--depth=0']), env)
    const j = JSON.parse(r.stdout) as { dependencies?: Record<string, unknown> } | null
    return j?.dependencies?.[OLD_PACKAGE] !== undefined
  } catch {
    return false
  }
}

/** What the engine check/install needs: a command runner that resolves with the exit code and output,
 * and rejects only when the command cannot start at all. */
type RunCommand = (
  argv: readonly string[],
  env?: Record<string, string>,
  timeoutMs?: number,
) => Promise<{ exitCode: number; stdout: string; stderr: string }>

async function probeEngine(run: RunCommand, platform: string, env: Record<string, string>): Promise<EngineProbe> {
  try {
    // npm exits non-zero but still prints JSON when the package is absent, so a non-zero exit is not a failure.
    const r = await run(npmLsArgv(platform), env)
    return { kind: 'checked', lsOutput: r.stdout }
  } catch {
    return { kind: 'probe-failed' }
  }
}

// The line of npm's error output that says what went wrong, without the code and path lines around it.
function npmReason(stderr: string): string {
  const lines = stderr.split('\n').map(l => l.replace(/^npm (ERR!|error)\s*/i, '').trim())
  return lines.find(l => l !== '' && !/^(code|syscall|path|dest|errno|npm warn)\b/i.test(l)) ?? ''
}

/**
 * Before a session starts its project's engine: when the engine is the old package or too old for this plugin,
 * replace it, after the usual countdown. An engine that is not installed at all is left to /pvg-vibe-web.
 */
export async function replaceOldEngine(
  seams: Pick<LaunchSeams, 'run' | 'decideUpdate'>,
  args: { platform: string; env: Record<string, string>; min: string; onInstall?: () => void },
): Promise<void> {
  const probe = await probeEngine(seams.run, args.platform, args.env)
  if (probe.kind === 'probe-failed' || !isNpmLsJson(probe.lsOutput) || readinessFromProbe(probe, args.min).ready) return
  const tooOld = parseGlobalEngineVersion(probe.lsOutput) !== undefined
  if (!tooOld && !(await hasOldPackage(seams.run, args.platform, args.env))) return
  if (await seams.decideUpdate('')) await ensureEngineReady(seams.run, args)
}

/**
 * Makes sure the global engine is present and at least `min`, installing or updating it with npm when it
 * is not. Any install (including a dev `npm link`) that already meets `min` reads as ready, so this never
 * clobbers it. When npm itself could not run or gave no usable output, no install is attempted (nothing to
 * build on). Never throws; returns the final readiness and a short note when it installed something.
 */
export async function ensureEngineReady(
  run: RunCommand,
  args: { platform: string; env: Record<string, string>; min: string; onInstall?: () => void },
): Promise<{ readiness: { ready: boolean; guidance?: string }; note: string }> {
  const { platform, env, min } = args
  const probe = await probeEngine(run, platform, env)
  const before = readinessFromProbe(probe, min)
  if (before.ready) return { readiness: before, note: '' }
  // Only a usable probe that simply shows the engine missing or too old is installable; a failed probe
  // (npm absent, or unparseable output) means there is nothing we can safely act on.
  if (probe.kind === 'probe-failed' || !isNpmLsJson(probe.lsOutput)) return { readiness: before, note: '' }
  const failed = (why: string) => ({
    readiness: { ready: false, guidance: `Installing it automatically did not work${why}. ${before.guidance}` },
    note: '',
  })
  args.onInstall?.()
  let installed: { exitCode: number; stderr: string }
  try {
    installed = await run(npmInstallArgv(platform), env, INSTALL_TIMEOUT_MS)
    // Force only over the engine's own old package. That package is left in place: removing it would remove the command too.
    if (installed.exitCode !== 0 && (await hasOldPackage(run, platform, env))) {
      installed = await run([...npmInstallArgv(platform), '--force'], env, INSTALL_TIMEOUT_MS)
    }
  } catch {
    return failed(': npm did not finish')
  }
  if (installed.exitCode !== 0) {
    const reason = npmReason(installed.stderr)
    return failed(reason ? `: ${reason}` : '')
  }
  const after = readinessFromProbe(await probeEngine(run, platform, env), min)
  return { readiness: after, note: after.ready ? 'Installed the Vibe-testing engine for you.' : '' }
}

/** Fire-and-forget: submit the typed request as a real prompt. Empty submits nothing; failures never escape. */
export function submitRequest(submit: (text: string) => Promise<unknown>, request: string): void {
  const trimmed = request.trim()
  if (!trimmed) return
  try {
    void Promise.resolve(submit(trimmed)).catch(() => {})
  } catch {
    // A synchronous throw from submit is swallowed the same way.
  }
}

/** Classifies the launch folder. The engine's own `.vibe/` directory does not make a folder non-empty. */
export function cwdStateOf(hasVibeJson: boolean, entries: string[]): 'empty' | 'project' | 'nonempty' {
  if (hasVibeJson) return 'project'
  return entries.filter((e) => e !== '.vibe').length === 0 ? 'empty' : 'nonempty'
}

// Auto-rebind is allowed only with a folder, a session id, a discovery file and a live engine.
export function shouldRebind(input: {
  cwd: string
  sessionId?: string
  hasDiscovery: boolean
  engineLive: boolean
}): boolean {
  return input.cwd !== '' && !!input.sessionId && input.hasDiscovery && input.engineLive
}

// True when a non-empty session id has not yet been reconnected, or — within the same session id
// (/clear keeps it) — when the binding is actually lost (watch disconnected / engine.json gone).
export function needsReconnect(
  currentSessionId: string | undefined,
  reconnectedSessionId: string | undefined,
  bindingLost = false,
): boolean {
  if (typeof currentSessionId !== 'string' || currentSessionId === '') return false
  return currentSessionId !== reconnectedSessionId || bindingLost
}

/**
 * What session-start should do for a folder: nothing when it holds no Vibe project; rebind when an
 * engine is already live; otherwise autoload — start the project's engine (it exists on disk but no
 * engine is running, e.g. after a clean shutdown). This is the decision that used to be missing: a
 * stopped project just returned "no discovery" and never came back.
 */
export function reconnectPlan(s: {
  hasProject: boolean
  hasDiscovery: boolean
  engineLive: boolean
  /** An unexpired restarting marker: the engine is coming back, so never start a competitor. */
  restarting?: boolean
}): 'none' | 'rebind' | 'autoload' | 'wait' {
  if (!s.hasProject) return 'none'
  if (s.hasDiscovery && s.engineLive) return 'rebind'
  if (s.restarting) return 'wait'
  return 'autoload'
}

// Reconnects this session to an already-running engine. Never throws; guidance ends '' on any failure.
export async function executeRebind(
  seams: LaunchSeams,
  args: {
    projectDir: string
    sessionId: string
    platform: string
    env: Record<string, string>
    found: { port: number; token: string }
  },
): Promise<void> {
  try {
    await seams.run(
      hostArgv(args.platform, ['provengo-vibe', 'bind', '--session', args.sessionId, '--project', args.projectDir]),
      args.env,
    )
    const g = await seams.fetchGuidance(`${pageUrl(args.found.port)}/api/session/guidance`, args.found.token)
    if (g.ok && g.text.trim() !== '') await seams.storeGuidance(g.text)
    else await seams.storeGuidance('')
  } catch {
    try {
      await seams.storeGuidance('')
    } catch {
      // best-effort
    }
  }
}
