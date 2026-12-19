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

export function osOpenArgv(url: string, platform: string): string[] {
  if (platform === 'win32') return ['cmd', '/c', 'start', '', url]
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

// Whether `npm ls` printed any JSON object at all (it exits non-zero when the package is absent).
export function isNpmLsJson(out: string): boolean {
  try {
    const j: unknown = JSON.parse(out)
    return typeof j === 'object' && j !== null
  } catch {
    return false
  }
}
