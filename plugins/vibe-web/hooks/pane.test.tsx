import { expect, test } from 'claude-code/testing'
import { UNBOUND_VIEW } from './paneState'
import type { PaneState, PaneView } from './paneState'

const PANE = {
  plugin: 'vibe-web',
  component: 'Pane',
  requestId: 'vibe-web',
  surface: 'desktop',
  props: {
    title: 'Vibe-testing',
    isFocused: false,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

const view = (o: Partial<PaneView>): PaneView => ({ ...UNBOUND_VIEW, ...o })

async function shown($: any, on: any, state: PaneState): Promise<string> {
  on('state.get', () => ({ value: { value: { shape: 'pane-v1', value: state }, version: 1 } }))
  const ui = await $.ui.mount(PANE)
  const nodes = await ui.findAll({ type: 'Text' })
  await ui.unmount()
  return nodes.map((n: { text: string }) => n.text).join('\n')
}

test('an approval need shows its label', async ($, on) => {
  const need = { id: 'n1', kind: 'approval', suiteId: 's1', title: 'T', label: 'Approve the login plan' } as const
  const out = await shown($, on, { view: view({ needsYou: [need] }), connected: true })
  expect(out).toContain('Approve the login plan')
})

test('workingNow shows a running count', async ($, on) => {
  const out = await shown($, on, { view: view({ workingNow: 2 }), connected: true })
  expect(out).toContain('2 running')
})

test('mirror mode shows the driving header', async ($, on) => {
  const out = await shown($, on, {
    view: view({ attach: { session: true, pane: true, mode: 'mirror' } }),
    connected: true,
  })
  expect(out).toContain('Driving from Claude Code')
})

test('the unbound view shows the open-a-project line', async ($, on) => {
  const out = await shown($, on, { view: UNBOUND_VIEW, connected: false })
  expect(out).toContain('Open a project with /pvg-vibe-web.')
})

test('connected but empty shows no suites yet, not the open line', async ($, on) => {
  const out = await shown($, on, { view: UNBOUND_VIEW, connected: true })
  expect(out).toContain('No suites yet.')
  expect(out).not.toContain('Open a project')
})

test('not connected with content shows the connecting note', async ($, on) => {
  const out = await shown($, on, { view: view({ workingNow: 1 }), connected: false })
  expect(out).toContain('Connecting')
})

test('a suite shows its title and run summary', async ($, on) => {
  const suite = { id: 's1', title: 'Checkout flow', status: 'running', latestRun: { status: 'running', summary: '3 of 5 checks passed' } } as const
  const out = await shown($, on, { view: view({ suites: [suite] }), connected: true })
  expect(out).toContain('Checkout flow')
  expect(out).toContain('3 of 5 checks passed')
})


