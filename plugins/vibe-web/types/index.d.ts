// The plugin's shared state contract: the Assistant guidance fetched from the engine.
declare module 'claude-code' {
  interface PluginState {
    'vibe-web': { guidance: string }
  }
}
