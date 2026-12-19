export type TermsFetch = (url: string) => Promise<{ ok: boolean; status: number; text: string }>

// True unless the engine positively reports the Terms of Use as not accepted. Everything else
// (inert engine 501, non-2xx, network error, unparseable body) fails open so the pane never blocks.
export async function probeTerms(fetch: TermsFetch, pageUrl: string): Promise<boolean> {
  try {
    const r = await fetch(`${pageUrl}/api/terms`)
    if (!r.ok) return true
    const json = JSON.parse(r.text) as { accepted?: unknown } | null
    return json?.accepted === false ? false : true
  } catch {
    return true
  }
}

export interface TermsPollDeps {
  probe(): Promise<boolean>
  onResult(accepted: boolean): void
  intervalMs: number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(id: unknown): void
  now?: () => number
}

// Polls probe() every intervalMs on the injected timer. After stop() nothing is reported or scheduled.
export function startTermsPoll(deps: TermsPollDeps): { stop(): void } {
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
    let accepted = true
    try {
      accepted = await deps.probe()
    } catch {
      accepted = true
    }
    if (stopped) return
    try {
      deps.onResult(accepted)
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
