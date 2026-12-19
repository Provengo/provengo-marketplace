// The /pvg-vibe-web launcher: a pure planner plus the ordered orchestration over injected seams.
import { engineReadiness, hostArgv, isNpmLsJson, osOpenArgv, pageUrl, parseGlobalEngineVersion } from './lib'

export type LaunchPlan =
  | { kind: 'guide-install'; text: string }
  | { kind: 'no-session'; text: string }
  | { kind: 'no-project'; text: string }
  | { kind: 'launch'; projectDir: string }

export function planLaunch(input: {
  cwd: string
  sessionId?: string
  engine: { ready: boolean; guidance?: string }
}): LaunchPlan {
  if (!input.engine.ready) {
    return {
      kind: 'guide-install',
      text:
        input.engine.guidance ??
        'The Vibe-testing engine is not ready. Install it with: npm install -g @provengo/vibe-testing - then run /pvg-vibe-web again.',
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
  return { kind: 'launch', projectDir: input.cwd }
}

export type LaunchSeams = {
  run: (
    argv: readonly string[],
    env?: Record<string, string>,
  ) => Promise<{ exitCode: number; stdout: string; stderr: string }>
  readFile: (path: string) => Promise<string>
  fetchGuidance: (
    url: string,
    token: string,
  ) => Promise<{ ok: boolean; status: number; text: string }>
  storeGuidance: (text: string) => Promise<void>
}

const fail = (what: string, r: { stderr: string }) =>
  `${what}${r.stderr.trim() ? ` (${r.stderr.trim().split('\n')[0]})` : ''}`

// Runs a `launch` plan in the required order:
// start -> read discovery -> bind -> guidance (404s before bind) -> store -> open page.
export async function executeLaunch(
  seams: LaunchSeams,
  args: { projectDir: string; sessionId: string; platform: string; env: Record<string, string> },
): Promise<string> {
  const { projectDir, sessionId, platform, env } = args
  // Clear first so a failed relaunch cannot leave stale guidance injected.
  try {
    await seams.storeGuidance('')
  } catch {
    // best-effort: a failed clear must not abort the launch
  }
  // A spawn rejection (command cannot start) lands on the same plain message as a non-zero exit.
  let started: { exitCode: number; stdout: string; stderr: string }
  try {
    started = await seams.run(
      hostArgv(platform, ['vibe-engine', 'start', '--detach', '--no-open', '--project', projectDir]),
      env,
    )
  } catch {
    return `Vibe-testing could not start. ${fail('Nothing was changed.', { stderr: '' })}`
  }
  if (started.exitCode !== 0) {
    return `Vibe-testing could not start. ${fail('Nothing was changed.', started)}`
  }

  let port: number
  let token: string
  try {
    const found = JSON.parse(await seams.readFile(`${projectDir}/.vibe/engine.json`)) as {
      port?: unknown
      token?: unknown
    }
    if (typeof found.port !== 'number' || typeof found.token !== 'string') throw new Error('bad')
    port = found.port
    token = found.token
  } catch {
    return 'Vibe-testing started, but its connection details could not be read, so this session was not connected. Run /pvg-vibe-web again.'
  }

  let bound: { exitCode: number; stdout: string; stderr: string }
  try {
    bound = await seams.run(
      hostArgv(platform, ['vibe-engine', 'bind', '--session', sessionId, '--project', projectDir]),
      env,
    )
  } catch {
    bound = { exitCode: 1, stdout: '', stderr: '' }
  }
  if (bound.exitCode !== 0) {
    return `Vibe-testing started, but this session could not be connected to it. ${fail('Run /pvg-vibe-web again.', bound)}`
  }

  let note = ''
  try {
    const g = await seams.fetchGuidance(`${pageUrl(port)}/api/session/guidance`, token)
    if (g.ok && g.text.trim() !== '') await seams.storeGuidance(g.text)
    else note = ' The working instructions could not be loaded this time, so you may need to explain the task more fully.'
  } catch {
    note = ' The working instructions could not be loaded this time, so you may need to explain the task more fully.'
  }

  let opened = true
  try {
    const o = await seams.run(osOpenArgv(pageUrl(port), platform))
    opened = o.exitCode === 0
  } catch {
    opened = false
  }
  const where = opened
    ? 'The Vibe-testing page is open'
    : `Open the Vibe-testing page yourself at ${pageUrl(port)}`
  return `Vibe-testing is running. ${where}. You can drive it from here by talking to me, or from the page. If you clear the conversation or resume an older one, restart Claude Code and run /pvg-vibe-web again.${note}`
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
  return hostArgv(platform, ['npm', 'ls', '-g', '@provengo/vibe-testing', '--json', '--depth=0'])
}
