import { expect, test } from 'claude-code/testing'
import { checkPluginUpdate, installPluginUpdate, newerPlugin } from './pluginUpdate'
import { UNBOUND_VIEW } from './paneState'
import type { PaneState } from './paneState'

const manifest = (version: string) => JSON.stringify({ name: 'vibe-web', version })

// An in-memory pane state behind the same calls the plugin uses.
function store(first: Partial<PaneState> = {}) {
  let entry: { value: any; version: number } = { value: { shape: 'pane-v2', value: { view: UNBOUND_VIEW, connected: true, ...first } }, version: 1 }
  const state = {
    get: async () => entry,
    set: async (_ref: unknown, value: unknown) => {
      entry = { value, version: entry.version + 1 }
      return { isSet: true, version: entry.version }
    },
  }
  return { state, now: () => (entry.value.value ?? entry.value) as PaneState }
}

const dollar = (s: { state: unknown }, over: { root?: string; own?: string; published?: string; env?: Record<string, string> } = {}) => ({
  state: s.state,
  plugin: { root: over.root ?? '/home/me/.claude/plugins/cache/provengo/vibe-web/0.1.8' },
  env: { get: async (k: string) => over.env?.[k] },
  fs: { read: async () => manifest(over.own ?? '0.1.8') },
  http: { fetch: async () => ({ ok: true, status: 200, text: manifest(over.published ?? '0.1.9') }) },
}) as any

test('newerPlugin: only a really newer version counts', () => {
  expect(newerPlugin(manifest('0.1.8'), manifest('0.1.10'))).toBe('0.1.10')
  expect(newerPlugin(manifest('0.1.8'), manifest('0.1.8'))).toBeNull()
  expect(newerPlugin(manifest('0.1.8'), manifest('0.1.7'))).toBeNull()
  expect(newerPlugin(manifest('0.1.8'), '<html>')).toBeNull()
})

test('a newer published plugin is offered', async () => {
  const s = store()
  await checkPluginUpdate(dollar(s))
  expect(s.now().pluginUpdate).toEqual({ version: '0.1.9', phase: 'offer' })
})

test('nothing is offered for the same version, a development folder, or when updates are switched off', async () => {
  const s = store()
  await checkPluginUpdate(dollar(s, { published: '0.1.8' }))
  await checkPluginUpdate(dollar(s, { root: '/repos/provengo-marketplace/plugins/vibe-web' }))
  await checkPluginUpdate(dollar(s, { env: { DISABLE_UPDATES: '1' } }))
  expect(s.now().pluginUpdate).toBeUndefined()
})

test('a finished update is not offered again by the next check', async () => {
  const s = store({ pluginUpdate: { version: '0.1.9', phase: 'done' } })
  await checkPluginUpdate(dollar(s))
  expect(s.now().pluginUpdate).toEqual({ version: '0.1.9', phase: 'done' })
})

for (const [exits, phase, count] of [[[0, 0], 'done', 2], [[1], 'failed', 1], [[0, 1], 'failed', 2]] as const) {
  test(`updating with exits ${exits.join()} ends as ${phase}`, async () => {
    const s = store()
    const runs: any[] = []
    const run = async (argv: string[], init: any) => (runs.push({ argv, init }), { exitCode: exits[runs.length - 1], stdout: '', stderr: '' })
    await installPluginUpdate({ state: s.state, process: { run } } as any, '0.1.9', 'linux')
    expect(s.now().pluginUpdate).toEqual({ version: '0.1.9', phase })
    expect(runs.length).toBe(count)
    expect(runs[0].argv.join(' ')).toBe('claude plugin marketplace update provengo')
    expect(runs[0].init.timeoutMs).toBeGreaterThan(30_000)
  })
}
