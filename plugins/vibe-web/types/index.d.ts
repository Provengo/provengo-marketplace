// The plugin's shared state contract (self-contained: no imports).
declare module 'claude-code' {
  interface PluginState {
    'vibe-web': {
      guidance: string
      // The project folder this session was bound to by /pvg-vibe-web; the mirror posts only when set.
      boundDir: string
      // The live pane view streamed by `provengo-vibe watch` (mirrors the engine's pane contract by shape).
      pane: Shaped<{
        view: {
          suites: {
            id: string
            title: string
            status: string
            percent?: number
            stage?: string
            activity?: string
            testsOutdated?: boolean
            latestRun?: { status: 'running' | 'done'; finished?: number; total?: number | null; summary?: string }
          }[]
          needsYou: {
            id: string
            kind: 'approval' | 'alert' | 'card' | 'data'
            suiteId: string | null
            title: string
            label: string
            chatId?: string
            cardId?: string
          }[]
          workingNow: number
          stage?: 'none' | 'before-scan' | 'scanning' | 'scanned' | 'suites'
          attach: { session: boolean; pane: boolean; mode: 'engine-run' | 'mirror' | 'informational' }
          toolWarning?: {
            id: string
            ok: boolean
            detail: string
            hint?: string
            guide?: { action: 'install' | 'update'; platform?: string }
          } | null
        }
        connected: boolean
        pageUrl?: string
        termsAccepted?: boolean
        launchedWithRequest?: boolean
        engineStale?: boolean
        pluginUpdate?: { version: string; phase: 'offer' | 'updating' | 'done' | 'failed' }
      }>
    }
  }
}
