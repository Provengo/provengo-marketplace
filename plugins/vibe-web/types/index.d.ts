// The plugin's shared state contract (self-contained: no imports).
declare module 'claude-code' {
  interface PluginState {
    'vibe-web': {
      guidance: string
      // The project folder this session was bound to by /pvg-vibe-web; the mirror posts only when set.
      boundDir: string
      // The live pane view streamed by `vibe-engine watch` (mirrors the engine's pane contract by shape).
      pane: Shaped<{
        view: {
          suites: {
            id: string
            title: string
            status: string
            percent?: number
            stage?: string
            activity?: string
            latestRun?: { status: 'running' | 'done'; finished?: number; total?: number | null; summary?: string }
          }[]
          needsYou: {
            id: string
            kind: 'approval' | 'alert' | 'card'
            suiteId: string | null
            title: string
            label: string
            chatId?: string
            cardId?: string
          }[]
          workingNow: number
          attach: { session: boolean; pane: boolean; mode: 'engine-run' | 'mirror' | 'informational' }
        }
        connected: boolean
      }>
    }
  }
}
