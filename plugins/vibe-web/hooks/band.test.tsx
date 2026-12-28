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

test('known site bugs show a red line and a clickable link in the band', async ($, on) => {
  // Terminal surface: a local http://127.0.0.1 href is a real link (remote surfaces require https/localhost).
  const ui = await mountBand($, on, { view: view({ siteBugs: 2 }), connected: true, pageUrl: 'http://127.0.0.1:4517' }, 'terminal')
  const out = await texts(ui)
  const link = await ui.find({ type: 'Link' })
  await ui.unmount()
  expect(out).toContain('There are known site bugs')
  expect(link?.props.href).toBe('http://127.0.0.1:4517/site-bugs')
  // the link is the inline "open the page" words in the sentence, not a redundant second row
  expect(link?.text).toContain('open the page')
  expect(link?.props.label).toBeUndefined()
})

test('no site-bugs line in the band when there are none', async ($, on) => {
  const ui = await mountBand($, on, { view: view({ siteBugs: 0 }), connected: true, pageUrl: 'http://127.0.0.1:4517' })
  const out = await texts(ui)
  await ui.unmount()
  expect(out).not.toContain('known site bugs')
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
  setActiveWatch({ send: async cmd => void sent.push(cmd), stop() {}, armRestartExpiry() {} })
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
  expect(out).toContain('Answer in chat, or open the page')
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

const WARN = { id: 'provengo', ok: false, detail: 'Provengo is not installed.', guide: { action: 'install' as const } }

async function mountGapBand(
  $: any,
  on: any,
  opts: { cwd: string; engineFile?: boolean; fsThrows?: boolean; surface?: string },
) {
  on('state.get', () => ({ value: { value: { shape: 'pane-v2', value: { view: UNBOUND_VIEW, connected: false } }, version: 1 } }))
  on('session.cwd', () => ({ value: opts.cwd }))
  on('fs.exists', () => {
    if (opts.fsThrows) throw new Error('fs blew up')
    return { value: opts.engineFile ?? false }
  })
  return $.ui.mount(bandFor(opts.surface ?? 'mobile'))
}

test('the pre-connect gap with a live engine marker shows the loud reconnect banner', async ($, on) => {
  const ui = await mountGapBand($, on, { cwd: '/proj', engineFile: true })
  const out = await texts(ui)
  await ui.unmount()
  expect(out).toContain("Send any message and I'll reconnect")
})

test('the pre-connect gap with no engine marker stays quiet', async ($, on) => {
  const ui = await mountGapBand($, on, { cwd: '/proj', engineFile: false })
  const out = await texts(ui)
  const buttons = await ui.findAll({ type: 'Button' })
  await ui.unmount()
  expect(out).not.toContain("Send any message and I'll reconnect")
  expect(buttons).toEqual([])
})

test('a throwing filesystem probe keeps the gap band quiet', async ($, on) => {
  const ui = await mountGapBand($, on, { cwd: '/proj', fsThrows: true })
  const out = await texts(ui)
  await ui.unmount()
  expect(out).not.toContain("Send any message and I'll reconnect")
})

test('a Provengo warning shows a loud install banner on the band', async ($, on) => {
  const ui = await mountBand($, on, { view: view({ toolWarning: WARN }), connected: true }, 'mobile')
  const out = await texts(ui)
  await ui.unmount()
  expect(out).toContain('Provengo is not installed.')
  expect(out).toContain('Ask me to install Provengo')
})

test('the Provengo banner shows alongside pending needs', async ($, on) => {
  const ui = await mountBand($, on, { view: view({ toolWarning: WARN, needsYou: [card('k1')] }), connected: true }, 'mobile')
  const out = await texts(ui)
  await ui.unmount()
  expect(out).toContain('Ask me to install Provengo')
  expect(out).toContain('Run check k1')
})

test('on restart the connected band shows the driving header and page link above needs', async ($, on) => {
  const ui = await mountBand($, on, {
    view: view({ needsYou: [card('k1')], attach: { session: true, pane: true, mode: 'mirror' } }),
    connected: true,
    pageUrl: 'http://127.0.0.1:4517',
  }, 'mobile')
  const out = await texts(ui)
  await ui.unmount()
  expect(out).toContain('Driving from Claude Code')
  expect(out).toContain('Open the page: http://127.0.0.1:4517')
  expect(out).toContain('Run check k1')
})

test('a connected band with nothing pending draws no header (stays quiet)', async ($, on) => {
  const ui = await mountBand($, on, { view: view({ attach: { session: true, pane: true, mode: 'mirror' } }), connected: true, pageUrl: 'http://127.0.0.1:4517' })
  const out = await texts(ui)
  const buttons = await ui.findAll({ type: 'Button' })
  await ui.unmount()
  expect(out).not.toContain('Driving from Claude Code')
  expect(out).not.toContain('Open the page')
  expect(buttons).toEqual([])
})

const placed = (isPlaced: boolean) => ({ id: 'vibe-web', title: 'Vibe-testing', isShown: isPlaced, isFocused: false, isPlaced })

test('when the pane is placed the band stays quiet entirely (the pane carries the needs too)', async ($, on) => {
  on('ui.panes', () => ({ value: [placed(true)] }))
  const ui = await mountBand($, on, {
    view: view({ toolWarning: WARN, needsYou: [card('k1')], attach: { session: true, pane: true, mode: 'mirror' } }),
    connected: true,
    pageUrl: 'http://127.0.0.1:4517',
  }, 'terminal')
  const out = await texts(ui)
  await ui.unmount()
  // The pane shows the cards; the band must not repeat them above the prompt.
  expect(out).not.toContain('Run check k1')
  expect(out).not.toContain('Driving from Claude Code')
  expect(out).not.toContain('Open the page')
  expect(out).not.toContain('Ask me to install Provengo')
})

test('when the pane is not placed the band still carries the pane-like rows', async ($, on) => {
  on('ui.panes', () => ({ value: [placed(false)] }))
  const ui = await mountBand($, on, {
    view: view({ toolWarning: WARN, needsYou: [card('k1')], attach: { session: true, pane: true, mode: 'mirror' } }),
    connected: true,
    pageUrl: 'http://127.0.0.1:4517',
  }, 'mobile')
  const out = await texts(ui)
  await ui.unmount()
  expect(out).toContain('Driving from Claude Code')
  expect(out).toContain('Ask me to install Provengo')
  expect(out).toContain('Run check k1')
})

test('in the gap with the pane placed the band stays quiet (the pane shows the cue)', async ($, on) => {
  on('ui.panes', () => ({ value: [placed(true)] }))
  const ui = await mountGapBand($, on, { cwd: '/proj', engineFile: true, surface: 'terminal' })
  const out = await texts(ui)
  await ui.unmount()
  expect(out).not.toContain("Send any message and I'll reconnect")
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

for (const surface of ['desktop', 'mobile', 'vscode'] as const) {
  test(`a pane placed in the terminal does not silence the band on ${surface}, which draws no pane`, async ($, on) => {
    on('ui.panes', () => ({ value: [placed(true)] }))
    const ui = await mountBand($, on, {
      view: view({ needsYou: [card('k1')], attach: { session: true, pane: true, mode: 'mirror' } }),
      connected: true,
    }, surface)
    const out = await texts(ui)
    await ui.unmount()
    expect(out).toContain('Driving from Claude Code')
    expect(out).toContain('Run check k1')
  })
}

test('once a desktop has drawn the pane, the band there stays quiet', async ($, on) => {
  on('ui.panes', () => ({ value: [placed(true)] }))
  on('state.get', () => ({ value: { value: { shape: 'pane-v2', value: { view: view({ needsYou: [card('k1')] }), connected: true } }, version: 1 } }))
  const pane = await $.ui.mount({
    plugin: 'vibe-web',
    component: 'Pane',
    requestId: 'vibe-web',
    surface: 'desktop',
    props: { title: 'Vibe-testing', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
  } as any)
  const band = await $.ui.mount(bandFor('desktop') as any)
  const out = await texts(band)
  await band.unmount()
  await pane.unmount()
  expect(out).not.toContain('Run check k1')
})
