import { expect, test } from 'claude-code/testing'
import { UNBOUND_VIEW } from './paneState'
import type { PaneState, PaneView } from './paneState'
import { registerBand } from './band'
import { setActiveWatch } from './watch'

const bandFor = (surface: string, hasSurvey = false) =>
  ({
    plugin: 'vibe-web',
    component: 'AbovePrompt',
    surface,
    props: {
      hasSurvey,
      isCollapsed: false,
      isWorking: false,
      maxRows: 10,
      bodyColumns: 40,
      scroll: { offset: 0, bodyRows: 10 },
      view: {},
    },
  }) as const

const view = (o: Partial<PaneView>): PaneView => ({ ...UNBOUND_VIEW, ...o })

const card = (id: string, label = `Run check ${id}`) =>
  ({ id, kind: 'card', chatId: `chat-${id}`, cardId: id, suiteId: null, title: 'Confirm', label }) as const

async function mountBand($: any, on: any, state: PaneState, surface = 'desktop', hasSurvey = false) {
  on('state.get', () => ({ value: { value: { shape: 'pane-v2', value: state }, version: 1 } }))
  return $.ui.mount(bandFor(surface, hasSurvey))
}

async function texts(ui: any): Promise<string> {
  const nodes = await ui.findAll({ type: 'Text' })
  return nodes.map((n: { text: string }) => n.text).join('\n')
}

test('renders pending card needs with Yes/No', async ($, on) => {
  const ui = await mountBand($, on, { view: view({ needsYou: [card('k1'), card('k2')] }), connected: true })
  const out = await texts(ui)
  const keys = (await ui.findAll({ type: 'Button' })).map((b: { key?: string }) => b.key)
  await ui.unmount()
  expect(out).toContain('Run check k1')
  expect(out).toContain('Run check k2')
  expect(keys).toEqual(['k1:confirm', 'k1:cancel', 'k2:confirm', 'k2:cancel'])
})

test('adds no row when nothing is pending', async ($, on) => {
  const ui = await mountBand($, on, { view: UNBOUND_VIEW, connected: true })
  const buttons = await ui.findAll({ type: 'Button' })
  const out = await texts(ui)
  await ui.unmount()
  expect(buttons).toEqual([])
  expect(out).not.toContain('more')
})

test('yields to a survey even with pending needs', async ($, on) => {
  const ui = await mountBand($, on, { view: view({ needsYou: [card('k1')] }), connected: true }, 'desktop', true)
  const buttons = await ui.findAll({ type: 'Button' })
  const out = await texts(ui)
  await ui.unmount()
  expect(buttons).toEqual([])
  expect(out).not.toContain('Run check k1')
})

test('pressing Yes on a card dispatches the same command the pane does', async ($, on) => {
  const sent: object[] = []
  setActiveWatch({ send: async cmd => void sent.push(cmd), stop() {} })
  // Capture the band's handler from this module graph, so the sendWatchCommand it calls is the
  // one setActiveWatch drives, then run its onPress directly from the tree it returns.
  let handler: any
  registerBand(((_ev: string, _opts: object, h: unknown) => void (handler = h)) as any)
  const Part = (p: any) => p.children
  const Btn = (p: any) => ({ label: p.children, onPress: p.onPress })
  const hand: any = {
    state: { get: async () => ({ value: { shape: 'pane-v2', value: { view: view({ needsYou: [card('k1')] }), connected: true } }, version: 1 }) },
    ui: { resolve: () => ({ Box: Part, Button: Btn, Text: Part }), toast: async () => undefined },
  }
  const findButton = (node: any, label: string): any => {
    if (!node || typeof node !== 'object') return undefined
    if (Array.isArray(node)) return node.map(c => findButton(c, label)).find(Boolean)
    return [node.label].flat().join('') === label ? node : undefined
  }
  try {
    const tree = await handler(hand, bandFor('desktop'), () => 'NEXT')
    const yes = findButton(tree, 'Yes')
    expect(yes).toBeDefined()
    await yes.onPress()
    await new Promise(r => (globalThis as any).setTimeout(r, 20))
  } finally {
    setActiveWatch(null)
  }
  expect(sent).toEqual([{ cmd: 'confirm', chatId: 'chat-k1', cardId: 'k1' }])
})
test('a need that cannot be answered inline shows the page hint and no button', async ($, on) => {
  const odd = { id: 'x1', kind: 'text', suiteId: null, title: 'T', label: 'Free text needed' } as any
  const ui = await mountBand($, on, { view: view({ needsYou: [odd] }), connected: true })
  const out = await texts(ui)
  const buttons = await ui.findAll({ type: 'Button' })
  await ui.unmount()
  expect(out).toContain('Free text needed')
  expect(out).toContain('Open in the page to reply')
  expect(buttons).toEqual([])
})

test('more than three needs show three plus a +2 more line', async ($, on) => {
  const needs = ['a', 'b', 'c', 'd', 'e'].map(i => card(i))
  const ui = await mountBand($, on, { view: view({ needsYou: needs }), connected: true })
  const out = await texts(ui)
  const buttons = await ui.findAll({ type: 'Button' })
  await ui.unmount()
  expect(out).toContain('Run check c')
  expect(out).not.toContain('Run check d')
  expect(buttons.length).toBe(6)
  expect(out).toContain('+2 more')
})

test('renders on a mobile surface with Yes/No labels', async ($, on) => {
  const ui = await mountBand($, on, { view: view({ needsYou: [card('k1')] }), connected: true }, 'mobile')
  const out = await texts(ui)
  const buttons = await ui.findAll({ type: 'Button' })
  await ui.unmount()
  expect(out).toContain('Run check k1')
  expect(buttons.length).toBe(2)
  expect(buttons.map((b: { text?: string }) => b.text)).toEqual(['Yes', 'No'])
})
