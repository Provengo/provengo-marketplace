import { atom, update } from 'claude-code'
import type { CoreEngineInterface } from 'claude-code'
import { compareEngineVersion, hostArgv } from './lib'
import { UNBOUND_VIEW } from './paneState'
import type { PaneState } from './paneState'

// The plugin validator only accepts an atom defined in the same file that updates it, so this
// repeats paneState.ts's paneAtom exactly (same address, same shape): both name one stored value.
const paneAtom = atom(
  { plugin: 'vibe-web', key: 'pane' } as const,
  { view: UNBOUND_VIEW, connected: false } as PaneState,
  { shape: 'pane-v2' },
)

// Claude Code leaves auto-update off for marketplaces like ours, and turning it on is the person's choice.
// So the plugin only looks for a newer version and offers it; nothing is installed until they press the button.
export const PUBLISHED_MANIFEST =
  'https://raw.githubusercontent.com/achiyae/provengo-marketplace/main/plugins/vibe-web/.claude-plugin/plugin.json'
export const UPDATE_COMMANDS = [
  ['claude', 'plugin', 'marketplace', 'update', 'provengo'],
  ['claude', 'plugin', 'update', 'vibe-web@provengo'],
] as const
const UPDATE_TIMEOUT_MS = 180_000

const versionOf = (text: string): string | null => {
  try {
    const v = (JSON.parse(text) as { version?: unknown } | null)?.version
    return typeof v === 'string' ? v : null
  } catch {
    return null
  }
}

/** The published version when it is newer than this one; null when not, or when it cannot be told. */
export function newerPlugin(ownManifest: string, publishedManifest: string): string | null {
  const own = versionOf(ownManifest)
  const published = versionOf(publishedManifest)
  return own && published && compareEngineVersion(own, published) === 'too-old' ? published : null
}

type CheckDollar = Pick<CoreEngineInterface, 'state' | 'fs' | 'http' | 'env'> & { plugin: { root: string } }

/** Look for a newer published plugin and put the offer in the pane. Never throws. */
export async function checkPluginUpdate($: CheckDollar): Promise<void> {
  try {
    // Only a copy installed from a marketplace can be updated; a development folder is left alone.
    if (!/[\\/]plugins[\\/]cache[\\/]/.test($.plugin.root)) return
    if ((await $.env.get('DISABLE_UPDATES')) || (await $.env.get('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'))) return
    const own = (await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`)) as string
    const r = await $.http.fetch(PUBLISHED_MANIFEST, { timeoutMs: 10_000 })
    const version = r.ok ? newerPlugin(own, r.text) : null
    if (!version) return
    await update($, paneAtom, (s: PaneState) =>
      s.pluginUpdate?.version === version ? s : { ...s, pluginUpdate: { version, phase: 'offer' as const } },
    )
  } catch {
    // Offline, or the page is not readable: nothing to offer.
  }
}

/** Run Claude Code's own update commands for this plugin, showing in the pane how it went. Never throws. */
export async function installPluginUpdate(
  $: Pick<CoreEngineInterface, 'state' | 'process'>,
  version: string,
  platform: string,
): Promise<void> {
  const show = (phase: 'updating' | 'done' | 'failed') =>
    update($, paneAtom, (s: PaneState) => ({ ...s, pluginUpdate: { version, phase } })).catch(() => undefined)
  await show('updating')
  let ok = true
  for (const argv of UPDATE_COMMANDS) {
    if (!ok) break
    try {
      ok = (await $.process.run(hostArgv(platform, [...argv]), { timeoutMs: UPDATE_TIMEOUT_MS })).exitCode === 0
    } catch {
      ok = false
    }
  }
  await show(ok ? 'done' : 'failed')
}
