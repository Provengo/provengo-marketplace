export type AttachFetch = (url: string, init: { headers: Record<string, string> }) => Promise<{ ok: boolean; status: number; text: string }>

// The attached MCP's build version from the engine's attach snapshot; undefined on any failure or absence.
export async function probeAttach(fetch: AttachFetch, pageUrl: string, token: string): Promise<string | undefined> {
  try {
    const r = await fetch(`${pageUrl}/api/attach`, { headers: { Authorization: `Bearer ${token}` } })
    if (!r.ok) return undefined
    const json = JSON.parse(r.text) as { sessionVersion?: unknown } | null
    const v = json?.sessionVersion
    return typeof v === 'string' && v !== '' ? v : undefined
  } catch {
    return undefined
  }
}

export interface StalePollDeps {
  check(): Promise<boolean>
  onResult(stale: boolean): void
  intervalMs: number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(id: unknown): void
}

// Re-checks staleness every intervalMs. A failed check reports not-stale; after stop() nothing runs.
export function startStalePoll(deps: StalePollDeps): { stop(): void } {
  let stopped = false
  let timer: unknown

  const schedule = () => {
    timer = deps.setTimeout(() => {
      timer = undefined
      void tick()
    }, deps.intervalMs)
  }

  async function tick(): Promise<void> {
    if (stopped) return
    let stale = false
    try {
      stale = await deps.check()
    } catch {
      stale = false
    }
    if (stopped) return
    try {
      deps.onResult(stale)
    } catch {
      // A failing sink must not end the poll.
    }
    if (!stopped) schedule()
  }

  schedule()

  return {
    stop(): void {
      stopped = true
      if (timer !== undefined) {
        deps.clearTimeout(timer)
        timer = undefined
      }
    },
  }
}
