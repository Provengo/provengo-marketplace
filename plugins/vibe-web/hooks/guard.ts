// Pure helpers for the guard hook. No imports: mod hooks have no Node.

/** Resolve `.`/`..`, unify slashes, drop empty parts. Keeps a leading `/` or `X:` drive as the first part. */
function normalize(p: string): string {
  const parts: string[] = []
  const abs = /^[\\/]/.test(p)
  for (const part of p.replace(/\\/g, '/').split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (parts.length > 0 && !/^[A-Za-z]:$/.test(parts[parts.length - 1] as string)) parts.pop()
      continue
    }
    parts.push(part)
  }
  return (abs ? '/' : '') + parts.join('/')
}

const isAbsolutePath = (p: string): boolean => /^([A-Za-z]:)?[\\/]/.test(p)

/**
 * True when `targetPath` is inside `<projectDir>/.vibe/` or is `<projectDir>/vibe.json`
 * (the layout in the engine's workspace.ts). Case-insensitive; a relative path is read
 * against the project directory. With no project directory there is nothing to protect.
 */
export function isEngineOwnedPath(projectDir: string | undefined | null, targetPath: string): boolean {
  if (!projectDir || !targetPath) return false
  // Fail closed on shapes a lexical check cannot resolve: Windows extended-length (\\?\), device (\\.\)
  // and UNC (\\host\share, //host/share) paths can still reach <project>/.vibe, so any such path that
  // names a .vibe segment or vibe.json is treated as owned, whatever root it resolves under.
  // (Symlinks and 8.3 short names remain a lexical blind spot; the engine's --restricted agents are the boundary.)
  if (/^[\\/]{2}/.test(targetPath)) {
    const segs = targetPath.split(/[\\/]+/).map(s => s.toLowerCase())
    if (segs.includes('.vibe') || segs[segs.length - 1] === 'vibe.json') return true
  }
  const root = normalize(projectDir).toLowerCase()
  if (root === '' || root === '/') return false
  const t = (isAbsolutePath(targetPath) ? normalize(targetPath) : normalize(`${root}/${targetPath}`)).toLowerCase()
  return t === `${root}/vibe.json` || t === `${root}/.vibe` || t.startsWith(`${root}/.vibe/`)
}

/**
 * Best-effort scan of a shell command: split it into words on whitespace, quotes and
 * shell operators, and report whether any word names an engine-owned path.
 */
export function bashTouchesEngineOwned(projectDir: string | undefined | null, command: string): boolean {
  if (!projectDir || !command) return false
  // Best-effort only: the real boundary is the engine and its --restricted agents.
  // Strip simple quotes first so quote-spliced words rejoin (rm .vi"be"/state.json -> .vibe/state.json).
  return command
    .replace(/["']/g, '')
    .split(/[\s"'`;|&<>()=,]+/)
    .some(word => word !== '' && isEngineOwnedPath(projectDir, word))
}

/** The engine sets VIBE_HOOK_URL in the env of every agent it starts; any value marks one. */
export function isEngineAgentValue(v: string | null | undefined): boolean {
  return Boolean(v)
}
