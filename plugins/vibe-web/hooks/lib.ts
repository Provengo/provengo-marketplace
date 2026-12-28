// Pure helpers for the /pvg-vibe-web launcher. No imports, no I/O.
// (platform is a plain string: no Node types are available here; it accepts NodeJS.Platform values.)

const INSTALL = 'npm install -g @provengo/vibe-testing'

function parse(v: string): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec((v ?? '').trim())
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

export function compareEngineVersion(
  installed: string,
  min: string,
): 'ok' | 'too-old' | 'unparseable' {
  const a = parse(installed)
  const b = parse(min)
  if (!a || !b) return 'unparseable'
  for (let i = 0; i < 3; i++) {
    const x = a[i] ?? 0
    const y = b[i] ?? 0
    if (x > y) return 'ok'
    if (x < y) return 'too-old'
  }
  return 'ok'
}

export function engineReadiness(
  input: { installedVersion?: string },
  min: string,
): { ready: boolean; guidance?: string } {
  const v = input.installedVersion
  if (v === undefined || v === '') {
    return {
      ready: false,
      guidance: `The Vibe-testing engine is not installed yet. Install it with: ${INSTALL} - then run /pvg-vibe-web again.`,
    }
  }
  const r = compareEngineVersion(v, min)
  if (r === 'too-old') {
    return {
      ready: false,
      guidance: `The installed Vibe-testing engine (${v}) is older than ${min}, which this plugin needs. Update it with: ${INSTALL} - then run /pvg-vibe-web again.`,
    }
  }
  if (r === 'unparseable') {
    return {
      ready: false,
      guidance: `Could not tell which version of the Vibe-testing engine is installed. Reinstall it with: ${INSTALL} - then run /pvg-vibe-web again.`,
    }
  }
  return { ready: true }
}

export function pageUrl(port: number): string {
  return `http://127.0.0.1:${port}`
}

// On Windows a globally installed command is a .cmd shim and there is no shell, so run it through cmd.
// Note: cmd.exe re-parses its arguments, so a project path containing `&` or `^` relies on the host's
// quoting of the argv entry. The variable args (project dir, session id, numeric port URL) are not
// attacker-controlled; we do not caret-escape because that would corrupt already-quoted paths with spaces.
export function hostArgv(platform: string, argv: string[]): string[] {
  return platform === 'win32' ? ['cmd', '/c', ...argv] : argv
}

export function osOpenArgv(url: string, platform: string): string[] {
  if (platform === 'win32') return hostArgv(platform, ['start', '', url])
  if (platform === 'darwin') return ['open', url]
  return ['xdg-open', url]
}

// Reads the installed engine version out of `npm ls -g @provengo/vibe-testing --json --depth=0`.
// Returns undefined when the package is not listed (or the JSON is not what npm prints).
export function parseGlobalEngineVersion(lsJson: string): string | undefined {
  try {
    const j = JSON.parse(lsJson) as {
      dependencies?: Record<string, { version?: unknown } | undefined>
    }
    const v = j?.dependencies?.['@provengo/vibe-testing']?.version
    return typeof v === 'string' && v !== '' ? v : undefined
  } catch {
    return undefined
  }
}

// Whether `npm ls` printed a JSON listing (no top-level error) (it exits non-zero when the package is absent).
export function isNpmLsJson(out: string): boolean {
  try {
    const j: unknown = JSON.parse(out)
    // A top-level \rror\ means npm itself failed (not just an absent package): treat as no usable listing.
    return typeof j === 'object' && j !== null && !('error' in j)
  } catch {
    return false
  }
}

export type Discovery = { port: number; token: string; version?: string }

// Reads `{ port, token }` out of the text of `.vibe/engine.json`; null when it is not usable.
export function parseDiscovery(text: string): Discovery | null {
  try {
    const found = JSON.parse(text) as { port?: unknown; token?: unknown; version?: unknown }
    if (typeof found.port !== 'number' || typeof found.token !== 'string') return null
    const version = typeof found.version === 'string' && found.version !== '' ? found.version : undefined
    return version === undefined ? { port: found.port, token: found.token } : { port: found.port, token: found.token, version }
  } catch {
    return null
  }
}

// True only when the attached MCP is strictly older than the running engine. A false banner is worse than none,
// so anything missing, unknown or unparseable is not stale.
export function isEngineStale(v: { engineVersion?: string; sessionVersion?: string }): boolean {
  const { engineVersion, sessionVersion } = v
  if (!engineVersion || !sessionVersion || sessionVersion === 'unknown') return false
  return compareEngineVersion(sessionVersion, engineVersion) === 'too-old'
}

// Reads the running engine's connection details for a project; null when absent or unreadable.
export async function readDiscovery(
  projectDir: string,
  $: { fs: { read: (path: string) => Promise<unknown> } },
): Promise<Discovery | null> {
  try {
    return parseDiscovery((await $.fs.read(`${projectDir}/.vibe/engine.json`)) as string)
  } catch {
    return null
  }
}

// The engine's `.vibe/restarting.json` deadline (epoch ms), only while it is still in the future;
// missing, corrupt or expired reads as null (the engine is not mid-restart).
export function parseRestarting(text: string, now: number): number | null {
  try {
    const raw = JSON.parse(text) as { until?: unknown } | null
    return raw && typeof raw.until === 'number' && Number.isFinite(raw.until) && raw.until > now ? raw.until : null
  } catch {
    return null
  }
}

// Reads the unexpired restart deadline for a project; null when there is none.
export async function readRestarting(
  projectDir: string,
  $: { fs: { read: (path: string) => Promise<unknown> } },
  now: number,
): Promise<number | null> {
  try {
    return parseRestarting((await $.fs.read(`${projectDir}/.vibe/restarting.json`)) as string, now)
  } catch {
    return null
  }
}

// What POST /api/engine/control answers. `agents-active` means in-scope engines have work running.
export type ControlReply = { ok: true } | { ok: false; reason: string; count?: number; engines?: string[] }

// Posts one engine-control request with the engine's own token. Null when the engine cannot be reached
// (no discovery, network failure, or a reply that is not the control API's JSON), so callers can fall back.
export async function postEngineControl(
  $: {
    fs: { read: (path: string) => Promise<unknown> }
    http: { fetch: (url: string, init?: any) => Promise<{ text: string }> }
  },
  projectDir: string,
  body: { op: 'stop' | 'restart'; all?: boolean; force?: boolean },
): Promise<ControlReply | null> {
  try {
    const found = await readDiscovery(projectDir, $)
    if (!found) return null
    const r = await $.http.fetch(pageUrl(found.port) + '/api/engine/control', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + found.token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const j = JSON.parse(r.text) as { ok?: unknown; reason?: unknown; count?: unknown; engines?: unknown } | null
    if (!j || typeof j.ok !== 'boolean') return null
    if (j.ok) return { ok: true }
    const out: { ok: false; reason: string; count?: number; engines?: string[] } = {
      ok: false,
      reason: typeof j.reason === 'string' ? j.reason : 'unknown',
    }
    if (typeof j.count === 'number') out.count = j.count
    if (Array.isArray(j.engines)) out.engines = j.engines.filter((x): x is string => typeof x === 'string')
    return out
  } catch {
    return null
  }
}

// True only when `${url}/api/health` answers ok; any failure or throw is false.
export async function probeHealth(
  fetchSeam: (url: string) => Promise<{ ok: boolean; status: number }>,
  url: string,
): Promise<boolean> {
  try {
    return Boolean((await fetchSeam(url + '/api/health')).ok)
  } catch {
    return false
  }
}

// The engine's /api/session/guidance returns { guidance: "<markdown>" }. Unwrap to the clean
// markdown so the stored guidance is not a JSON blob. A non-JSON body, or JSON without a string
// `guidance` field (an older engine), is returned unchanged.
export function unwrapGuidance(body: string): string {
  try {
    const parsed = JSON.parse(body) as { guidance?: unknown }
    if (parsed && typeof parsed.guidance === 'string') return parsed.guidance
  } catch {
    // Not JSON: use the body verbatim.
  }
  return body
}

// Parses the engine's `check-update` JSON `{updatable, latest, installed}`. null = unknown
// (empty, non-JSON, or fields missing), so the caller degrades gracefully.
export function parseCheckUpdate(stdout: string): { updatable: boolean; latest: string | null } | null {
  try {
    const j = JSON.parse(stdout) as { updatable?: unknown; latest?: unknown } | null
    if (!j || typeof j.updatable !== 'boolean') return null
    if (j.latest !== null && typeof j.latest !== 'string') return null
    return { updatable: j.updatable, latest: j.latest }
  } catch {
    return null
  }
}