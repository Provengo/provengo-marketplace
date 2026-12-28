// Pure planning for /pvg-vibe-stop: argument parsing and the reply copy for `provengo-vibe stop`.

export function parseStopArgs(raw: string): { all: boolean; force: boolean } {
  const words = raw.split(/\s+/).filter(w => w !== '')
  return { all: words.includes('--all'), force: words.includes('--force') }
}

// Engines stopped, read from the CLI's stdout. 0 only when the output affirmatively says nothing
// was running; undefined when it can't be told (empty or drifted wording).
export function parseStopCount(stdout: string, all: boolean): number | undefined {
  const lines = (stdout ?? '').split(/\r?\n/).map(l => l.trim()).filter(l => l !== '')
  if (all) {
    const stopped = lines.filter(l => l.startsWith('Stopped ')).length
    if (stopped > 0) return stopped
    if (lines.includes('No engines running.')) return 0
    // Every registry entry was stale: nothing was stopped.
    return lines.some(l => l.endsWith(': was not running')) ? 0 : undefined
  }
  if (lines.includes('Engine stopped')) return 1
  return lines.includes('Engine was not running') ? 0 : undefined
}

const NONE = 'No Vibe-testing backend is running.'

// Exit codes from `provengo-vibe stop`: 0 ok, 1 timeout, 2 some engine had work running.
// `count` is how many engines the run actually stopped (the CLI reports it only on stdout);
// when omitted, a zero exit is taken to mean something was stopped.
export function stopMessage(input: { all: boolean; exitCode: number; project?: string; count?: number }): string {
  const { all, exitCode, project, count } = input
  if (exitCode === 2) {
    return all
      ? 'A test is running on at least one engine; that one was not stopped. Re-run `/pvg-vibe-stop --all --force` to stop it anyway.'
      : `${project ?? 'This project'} has a test running; nothing was stopped. Re-run \`/pvg-vibe-stop --force\` to stop it anyway.`
  }
  if (exitCode === 1) return 'The backend did not stop in time.'
  if (exitCode !== 0) return 'Could not shut down the backend.'
  if (count === 0) return NONE
  return all ? `Shut down ${count ?? 1} Vibe-testing engine(s).` : `Shut down the backend for ${project ?? 'this project'}.`
}
