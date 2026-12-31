import { expect, test } from 'claude-code/testing'
import { UNBOUND_VIEW } from './paneState'
import type { PaneState, PaneView } from './paneState'
import { suiteAttention } from './pane'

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

async function shown(
  $: any,
  on: any,
  state: PaneState,
  opts: { cwd?: string; engineFile?: boolean } = {},
): Promise<string> {
  on('state.get', () => ({ value: { value: { shape: 'pane-v2', value: state }, version: 1 } }))
  // Default: no project folder, so the pre-connect gap resolves to the calm open-a-project line.
  on('session.cwd', () => ({ value: opts.cwd ?? '' }))
  // Only stub the engine-marker probe when a test opts into one (a non-empty cwd reaches it).
  if (opts.engineFile !== undefined) on('fs.exists', () => ({ value: opts.engineFile }))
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

const buttonsOf = async ($: any, on: any, state: PaneState, surface = 'desktop'): Promise<string[]> => {
  on('state.get', () => ({ value: { value: { shape: 'pane-v2', value: state }, version: 1 } }))
  on('session.cwd', () => ({ value: '' }))
  const ui = await $.ui.mount({ ...PANE, surface })
  const found = (await ui.findAll({ type: 'Button' })).map((b: { key?: string; text?: string }) => `${b.key} ${b.text}`)
  await ui.unmount()
  return found
}

test('a data need is answered in chat, by a button', async ($, on) => {
  const need = { id: 'd1', kind: 'data', suiteId: null, title: 'T', label: 'Approve the data plan' } as any
  expect(await buttonsOf($, on, { view: view({ needsYou: [need] }), connected: true })).toEqual(['d1:chat Answer in chat'])
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`an alert has only the buttons the engine takes, on ${surface}`, async ($, on) => {
    const base = { kind: 'alert', suiteId: 's1', title: 'T', label: 'L' } as const
    const needsYou = [
      { ...base, id: 'q', answers: { retry: 'Restart', dismiss: 'Not now', chat: false } },
      { ...base, id: 'w', answers: { chat: true }, detail: 'Which button pays?' },
    ]
    expect(await buttonsOf($, on, { view: view({ needsYou }), connected: true, pageUrl: 'http://127.0.0.1:4517' }, surface)).toEqual([
      'page:open Open the page', 'q:retry Restart', 'q:dismiss Not now', 'w:chat Answer in chat',
    ])
  })
}

test('an alert shows what it asks, and never sends the person to the page to reply', async ($, on) => {
  const need = { id: 'w', kind: 'alert', suiteId: 's1', title: 'T', label: 'L', answers: { chat: true }, detail: 'Which button pays?' } as const
  const out = await shown($, on, { view: view({ needsYou: [need] }), connected: true })
  expect(out).toContain('Which button pays?')
  expect(out).not.toContain('Open in the page to reply')
})

test('pressing Answer in chat enters a message about that alert', async ($, on) => {
  const need = { id: 'w7', kind: 'alert', suiteId: 's1', title: 'T', label: 'Search needs your answer', answers: { chat: true } } as const
  on('state.get', () => ({ value: { value: { shape: 'pane-v2', value: { view: view({ needsYou: [need] }), connected: true } }, version: 1 } }))
  const typed: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    typed.push(e.text)
    return { drop: 'test' } as any
  })
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'w7:chat' })
  await ui.unmount()
  expect(typed.length).toBe(1)
  expect(typed[0]).toContain('w7')
})

test('off the terminal, where local links are not clickable, site bugs open with a button', async ($, on) => {
  const state = { view: view({ siteBugs: 2 }), connected: true, pageUrl: 'http://127.0.0.1:4517' }
  expect(await buttonsOf($, on, state)).toEqual(['page:open Open the page', 'page:site-bugs Open the site bugs'])
})
test('a terminal pane hints the focus chord when a button is present', async ($, on) => {
  const need = { id: 'n1', kind: 'approval', suiteId: 's1', title: 'T', label: 'Approve the login plan' } as const
  on('state.get', () => ({ value: { value: { shape: 'pane-v2', value: { view: view({ needsYou: [need] }), connected: true } }, version: 1 } }))
  on('session.cwd', () => ({ value: '' }))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const out = (await ui.findAll({ type: 'Text' })).map((n: { text: string }) => n.text).join('\n')
  await ui.unmount()
  expect(out).toContain('Ctrl-X then Tab')
})

test('a non-terminal pane omits the focus-chord hint', async ($, on) => {
  const need = { id: 'n1', kind: 'approval', suiteId: 's1', title: 'T', label: 'Approve the login plan' } as const
  const out = await shown($, on, { view: view({ needsYou: [need] }), connected: true })
  expect(out).not.toContain('Ctrl-X then Tab')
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

test('connected but empty shows the bare-ready cue, not the open line', async ($, on) => {
  const out = await shown($, on, { view: UNBOUND_VIEW, connected: true, termsAccepted: true })
  expect(out).toContain('Ready. Tell me which site to test')
  expect(out).not.toContain('No suites yet')
  expect(out).not.toContain('Open a project')
})

test('terms unaccepted with a url shows the waiting line with the url', async ($, on) => {
  const out = await shown($, on, { view: UNBOUND_VIEW, connected: true, termsAccepted: false, pageUrl: 'http://127.0.0.1:4517' })
  expect(out).toContain('Waiting for you to accept the Terms of Use in the browser: http://127.0.0.1:4517')
})

test('terms unaccepted without a url shows the no-url waiting line', async ($, on) => {
  const out = await shown($, on, { view: UNBOUND_VIEW, connected: true, termsAccepted: false })
  expect(out).toContain('Waiting for you to accept the Terms of Use in the browser.')
  expect(out).not.toContain('browser: ')
  expect(out).not.toContain('undefined')
})

test('ready with a launch request says it is working from the request', async ($, on) => {
  const out = await shown($, on, { view: UNBOUND_VIEW, connected: true, termsAccepted: true, launchedWithRequest: true })
  expect(out).toContain("Ready — I'm working from your request.")
})

test('ready without a launch request asks which site to test', async ($, on) => {
  const out = await shown($, on, { view: UNBOUND_VIEW, connected: true, termsAccepted: true, launchedWithRequest: false })
  expect(out).toContain('Ready. Tell me which site to test')
})

test('undefined terms fail open to the ready cue, never the waiting line', async ($, on) => {
  const out = await shown($, on, { view: UNBOUND_VIEW, connected: true, launchedWithRequest: false })
  expect(out).toContain('Ready. Tell me which site to test')
  expect(out).not.toContain('Waiting for you to accept')
})

test('a scanning project says it is scanning, never asking which site', async ($, on) => {
  const out = await shown($, on, { view: view({ stage: 'scanning' }), connected: true, termsAccepted: true, launchedWithRequest: false, pageUrl: 'http://127.0.0.1:4517' })
  expect(out).toContain('Scanning the site now')
  expect(out).not.toContain('Tell me which site to test')
})

test('a scanned project says to review it, never asking which site', async ($, on) => {
  const out = await shown($, on, { view: view({ stage: 'scanned' }), connected: true, termsAccepted: true, launchedWithRequest: false, pageUrl: 'http://127.0.0.1:4517' })
  expect(out).toContain('Scan done — review it and pick suites')
  expect(out).not.toContain('Tell me which site to test')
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

test('the suite list is headed by "Test suites:"', async ($, on) => {
  const suite = { id: 's1', title: 'Checkout flow', status: 'running' } as const
  const out = await shown($, on, { view: view({ suites: [suite] }), connected: true })
  expect(out).toContain('Test suites:')
})

test('no "Test suites:" header when there are no suites', async ($, on) => {
  const out = await shown($, on, { view: view({ workingNow: 1 }), connected: true })
  expect(out).not.toContain('Test suites:')
})

test('the pane draws every suite, not a height-capped subset (it scrolls instead of cutting)', async ($, on) => {
  // 40 suites far exceed any old row budget; all must still render because the pane scrolls.
  const suites = Array.from({ length: 40 }, (_, i) => ({ id: `s${i}`, title: `Suite number ${i}`, status: 'done' as const }))
  const out = await shown($, on, { view: view({ suites }), connected: true })
  expect(out).toContain('Suite number 0')
  expect(out).toContain('Suite number 39')
})

test('a card label folds (wrap) so a long confirm line is fully readable before confirming', async ($, on) => {
  const need = { id: 'c1', kind: 'card', chatId: 'chat-c1', cardId: 'c1', suiteId: 's1', title: 'Confirm', label: 'I will set all five coverage goals for Create an issue, with one test per goal' } as const
  on('state.get', () => ({ value: { value: { shape: 'pane-v2', value: { view: view({ needsYou: [need] }), connected: true } }, version: 1 } }))
  on('session.cwd', () => ({ value: '' }))
  const ui = await $.ui.mount(PANE)
  const label = await ui.find({ type: 'Text', text: /five coverage goals/ })
  await ui.unmount()
  expect(label?.props.wrap).toBe('wrap')
})



const NEED = { id: 'n1', kind: 'approval', suiteId: 's1', title: 'T', label: 'Approve the login plan' } as const
const ALERT = { id: 'n2', kind: 'alert', suiteId: null, title: 'T', label: 'A check broke' } as const

async function press($: any, on: any, state: PaneState, key: string): Promise<string[]> {
  const toasts: string[] = []
  on('state.get', () => ({ value: { value: { shape: 'pane-v2', value: state }, version: 1 } }))
  on('ui.toast', (_: unknown, e: { text: string }) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  const ui = await $.ui.mount(PANE)
  await ui.press({ key })
  await ui.unmount()
  return toasts
}

test('an approval need has Yes and No buttons; an alert has Dismiss and Try again', async ($, on) => {
  on('state.get', () => ({ value: { value: { shape: 'pane-v2', value: { view: view({ needsYou: [NEED, ALERT] }), connected: true } }, version: 1 } }))
  const ui = await $.ui.mount(PANE)
  const keys = (await ui.findAll({ type: 'Button' })).map((b: { key?: string }) => b.key)
  await ui.unmount()
  expect(keys).toEqual(['n1:approve', 'n1:deny', 'n2:dismiss', 'n2:retry'])
})

test('a card need has Yes and No buttons that confirm and cancel', async ($, on) => {
  const card = { id: 'k1', kind: 'card', chatId: 'c1', cardId: 'k1', suiteId: null, title: 'Confirm', label: 'Run the login check' } as const
  on('state.get', () => ({ value: { value: { shape: 'pane-v2', value: { view: view({ needsYou: [card] }), connected: true } }, version: 1 } }))
  const ui = await $.ui.mount(PANE)
  const keys = (await ui.findAll({ type: 'Button' })).map((b: { key?: string }) => b.key)
  await ui.unmount()
  expect(keys).toEqual(['k1:confirm', 'k1:cancel'])
})

test('the launched idle line points at the prompt, not chat', async ($, on) => {
  const out = await shown($, on, { view: UNBOUND_VIEW, connected: true, termsAccepted: true, launchedWithRequest: true })
  expect(out).toContain('answer at the prompt below')
  expect(out).not.toContain('answer in chat')
})

test('pressing a button while disconnected toasts the plain message', async ($, on) => {
  const toasts = await press($, on, { view: view({ needsYou: [NEED] }), connected: false }, 'n1:approve')
  expect(toasts).toEqual(["Can't reach Vibe-testing right now."])
})

test('a stored pane-v1 value is declined after the shape bump and the initial view shows', async ($, on) => {
  const stale = { view: view({ needsYou: [{ id: 'old', kind: 'approval', suiteId: null, title: 'T', label: 'STALE-V1-LABEL' }] }), connected: true }
  on('state.get', () => ({ value: { value: { shape: 'pane-v1', value: stale }, version: 1 } }))
  on('session.cwd', () => ({ value: '' }))
  const ui = await $.ui.mount(PANE)
  const nodes = await ui.findAll({ type: 'Text' })
  await ui.unmount()
  const out = nodes.map((n: { text: string }) => n.text).join('\n')
  expect(out).not.toContain('STALE-V1-LABEL')
  expect(out).toContain('Open a project with /pvg-vibe-web.')
})

async function shownInGap(
  $: any,
  on: any,
  opts: { cwd: string; engineFile?: boolean; fsThrows?: boolean; paths?: string[]; surface?: 'terminal' },
): Promise<string> {
  on('state.get', () => ({ value: { value: { shape: 'pane-v2', value: { view: UNBOUND_VIEW, connected: false } }, version: 1 } }))
  on('session.cwd', () => ({ value: opts.cwd }))
  on('fs.exists', (_: unknown, e: { path: string }) => {
    opts.paths?.push(e.path)
    if (opts.fsThrows) throw new Error('fs blew up')
    return { value: opts.engineFile ?? false }
  })
  const ui = await $.ui.mount(opts.surface ? { ...PANE, surface: opts.surface } : PANE)
  const nodes = await ui.findAll({ type: 'Text' })
  await ui.unmount()
  return nodes.map((n: { text: string }) => n.text).join('\n')
}

test('the pre-connect gap with a live engine marker shows the loud reconnect line', async ($, on) => {
  const paths: string[] = []
  // On the terminal: an app surface redraws once after its first pane draw, which probes again.
  const out = await shownInGap($, on, { cwd: '/proj', engineFile: true, paths, surface: 'terminal' })
  expect(out).toContain("Send any message and I'll reconnect")
  expect(out).not.toContain('Open a project with /pvg-vibe-web.')
  // It probes the engine's own marker under the session folder (path is OS-normalized).
  expect(paths.length).toBe(1)
  expect(paths[0]).toContain('proj')
  expect(paths[0]).toContain('.vibe')
  expect(paths[0]).toContain('engine.json')
})

test('the pre-connect gap with no engine marker shows the calm open-a-project line', async ($, on) => {
  const out = await shownInGap($, on, { cwd: '/proj', engineFile: false })
  expect(out).toContain('Open a project with /pvg-vibe-web.')
  expect(out).not.toContain("Send any message and I'll reconnect")
})

test('an empty session cwd short-circuits: calm line, and no filesystem probe', async ($, on) => {
  const paths: string[] = []
  const out = await shownInGap($, on, { cwd: '', engineFile: true, paths })
  expect(out).toContain('Open a project with /pvg-vibe-web.')
  expect(out).not.toContain("Send any message and I'll reconnect")
  expect(paths).toEqual([])
})

test('a throwing filesystem probe fails closed to the calm line', async ($, on) => {
  const out = await shownInGap($, on, { cwd: '/proj', fsThrows: true })
  expect(out).toContain('Open a project with /pvg-vibe-web.')
  expect(out).not.toContain("Send any message and I'll reconnect")
})

test('was connected, now gone with no engine marker: shows the restart hint', async ($, on) => {
  const out = await shown($, on, { view: UNBOUND_VIEW, connected: false, everConnected: true }, { cwd: '/proj', engineFile: false })
  expect(out).toContain('Engine stopped')
  expect(out).toContain('/pvg-vibe-web')
  expect(out).not.toContain('Open a project')
})

test('never connected (flag false) with no engine marker: still the fresh open-a-project line', async ($, on) => {
  const out = await shown($, on, { view: UNBOUND_VIEW, connected: false, everConnected: false }, { cwd: '/proj', engineFile: false })
  expect(out).toContain('Open a project with /pvg-vibe-web.')
  expect(out).not.toContain('Engine stopped')
})

test('never connected (flag omitted) with no engine marker: still the fresh open-a-project line', async ($, on) => {
  const out = await shown($, on, { view: UNBOUND_VIEW, connected: false }, { cwd: '/proj', engineFile: false })
  expect(out).toContain('Open a project with /pvg-vibe-web.')
  expect(out).not.toContain('Engine stopped')
})

test('engine marker present wins over everConnected: reconnect line, not the restart hint', async ($, on) => {
  const out = await shown($, on, { view: UNBOUND_VIEW, connected: false, everConnected: true }, { cwd: '/proj', engineFile: true })
  expect(out).toContain("Send any message and I'll reconnect")
  expect(out).not.toContain('Engine stopped')
})

test('a connected pane with a url always shows the page address, even with needs and suites', async ($, on) => {
  const suite = { id: 's1', title: 'Checkout flow', status: 'running' } as const
  const out = await shown($, on, { view: view({ needsYou: [NEED], suites: [suite] }), connected: true, termsAccepted: true, pageUrl: 'http://127.0.0.1:4517' })
  expect(out).toContain('http://127.0.0.1:4517')
  expect(out).toContain('Approve the login plan')
})

test('known site bugs show a red line and a clickable link to the site-bugs page', async ($, on) => {
  on('state.get', () => ({ value: { value: { shape: 'pane-v2', value: { view: view({ siteBugs: 3 }), connected: true, pageUrl: 'http://127.0.0.1:4517' } }, version: 1 } }))
  on('session.cwd', () => ({ value: '' }))
  // Terminal surface: a local http://127.0.0.1 href is a real link (remote surfaces require https/localhost).
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const out = (await ui.findAll({ type: 'Text' })).map((n: { text: string }) => n.text).join('\n')
  const link = await ui.find({ type: 'Link' })
  await ui.unmount()
  expect(out).toContain('There are known site bugs')
  expect(link?.props.href).toBe('http://127.0.0.1:4517/site-bugs')
  // the link is the inline "open the page" words in the sentence, not a redundant second row
  expect(link?.text).toContain('open the page')
  expect(link?.props.label).toBeUndefined()
})

test('autopilot mode shows a quiet "Autopilot on" line', async ($, on) => {
  const out = await shown($, on, { view: view({ autopilot: true }), connected: true, pageUrl: 'http://127.0.0.1:4517' })
  expect(out).toContain('Autopilot on')
})

test('no "Autopilot on" line when hands-on, or when the engine does not send the flag', async ($, on) => {
  const off = await shown($, on, { view: view({ autopilot: false }), connected: true, pageUrl: 'http://127.0.0.1:4517' })
  expect(off).not.toContain('Autopilot')
  expect(UNBOUND_VIEW.autopilot).toBe(false)
})

test('no site-bugs line when there are none', async ($, on) => {
  const out = await shown($, on, { view: view({ siteBugs: 0 }), connected: true, pageUrl: 'http://127.0.0.1:4517' })
  expect(out).not.toContain('known site bugs')
})

test('no page link when not connected', async ($, on) => {
  const out = await shown($, on, { view: view({ workingNow: 1 }), connected: false, pageUrl: 'http://127.0.0.1:4517' })
  expect(out).not.toContain('Open the page')
})

test('no page link without a url', async ($, on) => {
  const out = await shown($, on, { view: view({ workingNow: 1 }), connected: true })
  expect(out).not.toContain('Open the page')
})

test('engineStale shows the restart banner', async ($, on) => {
  const out = await shown($, on, { view: UNBOUND_VIEW, connected: true, engineStale: true })
  expect(out).toContain('Vibe-testing was updated — fully quit and relaunch Claude Code to finish. /clear is not enough.')
})

test('engineStale false shows no banner', async ($, on) => {
  const out = await shown($, on, { view: UNBOUND_VIEW, connected: true, engineStale: false })
  expect(out).not.toContain('relaunch')
})

const WARN = { id: 'provengo', ok: false, detail: 'Provengo is not installed.', guide: { action: 'install' as const } }

test('a toolWarning shows its detail and the install pointer', async ($, on) => {
  const out = await shown($, on, { view: view({ toolWarning: WARN, workingNow: 1 }), connected: true })
  expect(out).toContain('Provengo is not installed.')
  expect(out).toContain('Ask me to install Provengo')
})

test('a toolWarning without a guide (install running) shows its detail but no install pointer', async ($, on) => {
  const installing = { id: 'provengo', ok: false, detail: 'Installing Provengo…' }
  const out = await shown($, on, { view: view({ toolWarning: installing, workingNow: 1 }), connected: true })
  expect(out).toContain('Installing Provengo…')
  expect(out).not.toContain('Ask me to install Provengo')
})

test('the toolWarning shows in the idle state too', async ($, on) => {
  const out = await shown($, on, { view: view({ toolWarning: WARN }), connected: true, termsAccepted: true })
  expect(out).toContain('Provengo is not installed.')
  expect(out).toContain('Ready. Tell me which site to test')
})

test('a null toolWarning shows no notice', async ($, on) => {
  const out = await shown($, on, { view: view({ toolWarning: null }), connected: true })
  expect(out).not.toContain('Provengo')
})

test('an ok toolWarning shows no notice', async ($, on) => {
  const out = await shown($, on, { view: view({ toolWarning: { ...WARN, ok: true } }), connected: true })
  expect(out).not.toContain('Provengo')
})

test('engineStale undefined shows no banner', async ($, on) => {
  const out = await shown($, on, { view: UNBOUND_VIEW, connected: true })
  expect(out).not.toContain('relaunch')
})
test('suiteAttention: your turn', () => {
  for (const status of ['waiting-user', 'waiting-approval', 'alert']) expect(suiteAttention({ id: 's', title: 'T', status })).toBe('your-turn')
  expect(suiteAttention({ id: 's', title: 'T', status: 'done', testsOutdated: true })).toBe('your-turn')
})

test('suiteAttention: working', () => {
  for (const status of ['queued', 'working', 'running']) expect(suiteAttention({ id: 's', title: 'T', status })).toBe('working')
})

test('suiteAttention: idle', () => {
  for (const status of ['ready', 'done']) expect(suiteAttention({ id: 's', title: 'T', status })).toBe('idle')
})

test('suiteAttention trusts the engine\'s attention when it is sent, over the status fallback', () => {
  // An enrich gate the engine marked working (autopilot crossing it) must not read as your-turn.
  expect(suiteAttention({ id: 's', title: 'T', status: 'waiting-user', attention: 'working' })).toBe('working')
  // A diagnosing suite the engine marked working must not read as your-turn either.
  expect(suiteAttention({ id: 's', title: 'T', status: 'alert', attention: 'working' })).toBe('working')
  // And a genuine your-turn still comes through.
  expect(suiteAttention({ id: 's', title: 'T', status: 'working', attention: 'your-turn' })).toBe('your-turn')
})

test('a your-turn suite leads the row with the marker and shows the reminder', async ($, on) => {
  const out = await shown($, on, { view: view({ suites: [{ id: 's1', title: 'T', status: 'waiting-user' } as any] }), connected: true })
  // The marker is its own node and leads the row (a trailing separator), not appended after the body.
  expect(out).toContain('your turn - ')
  expect(out).toContain('open the page, or ask me here')
})

test('an idle suite shows neither marker nor reminder', async ($, on) => {
  const out = await shown($, on, { view: view({ suites: [{ id: 's1', title: 'T', status: 'done' } as any] }), connected: true })
  expect(out).not.toContain('your turn')
  expect(out).not.toContain('open the page, or ask me here')
})

test('a working suite leads the row with the working marker, not your turn', async ($, on) => {
  const out = await shown($, on, { view: view({ suites: [{ id: 's1', title: 'T', status: 'running' } as any] }), connected: true })
  expect(out).toContain('working - ')
  expect(out).not.toContain('your turn')
  expect(out).not.toContain('open the page, or ask me here')
})

// ---- update note + restart confirmation ----

const UPDATE = { version: '0.5.0' }

// A stateful pane atom plus a recording engine-control endpoint. `reply` answers each control POST in turn.
function seedUpdate($: any, on: any, state: PaneState, replies: string[], opts: { down?: boolean } = {}) {
  const posts: { url: string; headers?: Record<string, string>; body: any }[] = []
  const toasts: string[] = []
  let stored: PaneState = state
  on('state.get', (_: any, e: any) =>
    e?.key === 'boundDir'
      ? { value: { value: undefined, version: 0 } }
      : { value: { value: { shape: 'pane-v2', value: stored }, version: 1 } })
  on('state.set', (_: any, e: any) => {
    stored = (e.value?.value ?? e.value) as PaneState
    return { value: { isSet: true, version: 2 } }
  })
  on('session.cwd', () => ({ value: '/proj' }))
  on('fs.read', () => ({ value: JSON.stringify({ port: 4517, token: 'tok' }) }))
  on('http.fetch', (_: any, e: any) => {
    if (opts.down) throw new Error('ECONNREFUSED')
    const init = e.init ?? e
    posts.push({ url: e.url, headers: init.headers, body: JSON.parse(init.body) })
    return { value: { status: 200, ok: true, headers: {}, text: replies.shift() ?? '{"ok":true}' } }
  })
  on('ui.toast', (_: any, e: { text: string }) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  return { posts, toasts, current: () => stored }
}

// The stub store does not trigger a redraw (the host does), so draw the stored state afresh.
async function redrawn($: any): Promise<{ ui: any; out: string }> {
  const ui = await $.ui.mount(PANE)
  return { ui, out: await texts(ui) }
}

async function texts(ui: any): Promise<string> {
  return (await ui.findAll({ type: 'Text' })).map((n: { text: string }) => n.text).join('\n')
}

test('an update in the view shows the "Update available (version X)" line and a restart control', async ($, on) => {
  on('state.get', () => ({ value: { value: { shape: 'pane-v2', value: { view: view({ update: UPDATE }), connected: true } }, version: 1 } }))
  const ui = await $.ui.mount(PANE)
  const out = await texts(ui)
  const keys = (await ui.findAll({ type: 'Button' })).map((b: { key?: string }) => b.key)
  await ui.unmount()
  expect(out).toContain('Update available (version 0.5.0)')
  expect(keys).toEqual(['update:restart'])
})

test('no update line when the view carries no update', async ($, on) => {
  const out = await shown($, on, { view: view({ update: null }), connected: true })
  expect(out).not.toContain('Update available')
})

test('no update line for the unbound view (older engines send no update)', async ($, on) => {
  const out = await shown($, on, { view: UNBOUND_VIEW, connected: true })
  expect(out).not.toContain('Update available')
})

test('confirming posts {op:restart,all:true} with the engine token, then shows the restarting line', async ($, on) => {
  const seeded = seedUpdate($, on, { view: view({ update: UPDATE }), connected: true }, ['{"ok":true}'])
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'update:restart' })
  expect(seeded.posts.length).toBe(1)
  expect(seeded.posts[0]!.url).toBe('http://127.0.0.1:4517/api/engine/control')
  expect(seeded.posts[0]!.headers?.Authorization).toBe('Bearer tok')
  expect(seeded.posts[0]!.body).toEqual({ op: 'restart', all: true })
  expect(seeded.current().updateRestart).toMatchObject({ phase: 'restarting' })
  await ui.unmount()
  const again = await redrawn($)
  await again.ui.unmount()
  expect(again.out).toContain('Updating and restarting')
  expect(again.out).not.toContain('Restart to update')
})

test('an agents-active reply raises the alert and a force confirmation that posts force:true', async ($, on) => {
  const seeded = seedUpdate($, on, { view: view({ update: UPDATE }), connected: true }, [
    '{"ok":false,"reason":"agents-active","engines":["/proj"],"count":2}',
    '{"ok":true}',
  ])
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'update:restart' })
  expect(seeded.posts[0]!.body).toEqual({ op: 'restart', all: true })
  expect(seeded.current().updateRestart).toEqual({ phase: 'agents-active', count: 2 })
  await ui.unmount()
  const again = await redrawn($)
  expect(again.out).toContain('2 agents are still working; restarting now will stop them.')
  const keys = (await again.ui.findAll({ type: 'Button' })).map((b: { key?: string }) => b.key)
  expect(keys).toEqual(['update:force', 'update:cancel'])
  await again.ui.press({ key: 'update:force' })
  expect(seeded.posts[1]!.body).toEqual({ op: 'restart', all: true, force: true })
  expect(seeded.current().updateRestart).toMatchObject({ phase: 'restarting' })
  await again.ui.unmount()
})

test('an unreachable engine toasts the plain message and leaves the note as it was', async ($, on) => {
  const seeded = seedUpdate($, on, { view: view({ update: UPDATE }), connected: true }, [], { down: true })
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'update:restart' })
  await ui.unmount()
  expect(seeded.toasts).toEqual(["Can't reach Vibe-testing right now."])
  expect(seeded.current().updateRestart).toBeUndefined()
})

test('a newer plugin is offered with a button; pressing it runs the update commands', async ($, on) => {
  const seeded = seedUpdate($, on, { view: view({}), connected: true, pluginUpdate: { version: '0.1.9', phase: 'offer' } }, [])
  const ran: string[] = []
  on('process.run', (_: any, e: any) => {
    ran.push(e.argv.join(' '))
    return { value: { exitCode: 0, stdout: '', stderr: '' } } as any
  })
  const { ui, out } = await redrawn($)
  expect(out).toContain('Plugin update available (version 0.1.9)')
  expect(ran).toEqual([])
  await ui.press({ key: 'plugin:update' })
  for (let i = 0; i < 200; i++) await Promise.resolve()
  expect(ran.length).toBe(2)
  expect(ran[1]).toContain('claude plugin update vibe-web@provengo')
  expect(seeded.current().pluginUpdate).toEqual({ version: '0.1.9', phase: 'done' })
  await ui.unmount()
})

for (const [phase, text] of [['done', 'quit and reopen Claude Code'], ['failed', 'claude plugin update vibe-web@provengo'], ['updating', 'Updating the plugin']] as const) {
  test(`a plugin update that is ${phase} says so and offers no button`, async ($, on) => {
    seedUpdate($, on, { view: view({}), connected: true, pluginUpdate: { version: '0.1.9', phase } }, [])
    const { ui, out } = await redrawn($)
    expect(out).toContain(text)
    expect((await ui.findAll({ type: 'Button' })).map((b: { key?: string }) => b.key)).not.toContain('plugin:update')
    await ui.unmount()
  })
}

for (const [link, text] of [
  ['reconnecting', 'Reconnecting to this project'],
  ['stopped', 'Engine stopped — run /pvg-vibe-web to restart.'],
  ['failed', 'could not be started again'],
] as const) {
  test(`an existing project whose engine is gone (${link}) never looks like a new one`, async ($, on) => {
    const state = { view: UNBOUND_VIEW, connected: true, everConnected: true, pageUrl: 'http://127.0.0.1:4517', link }
    const out = await shown($, on, state)
    expect(out).toContain(text)
    expect(out).not.toContain('Tell me which site to test')
    expect(out).not.toContain('4517')
  })
}
