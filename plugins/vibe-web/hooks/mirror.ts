// Pure helpers for the two-way mirror between the page and the console. No imports, no I/O.

// A submit raised by a plugin's own `$.prompt.submit` carries origin { kind: 'plugin', name }.
// It must not be mirrored back to the page, or a message would loop forever.
export function isPluginOrigin(e: { origin?: { kind?: string } }): boolean {
  return e?.origin?.kind === 'plugin'
}

// The main session's turn has no agentId; a spawned sub-agent or teammate turn carries one.
export function isMainTurn(e: { agentId?: string }): boolean {
  return e?.agentId === undefined
}

export function mirrorPost(
  kind: 'assistant' | 'user',
  text: string,
): { path: string; body: { text: string } } | null {
  if (typeof text !== 'string' || text.trim() === '') return null
  return { path: kind === 'assistant' ? '/api/mirror/assistant' : '/api/mirror/user', body: { text } }
}
