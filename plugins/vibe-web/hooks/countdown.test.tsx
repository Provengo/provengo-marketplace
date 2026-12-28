import { expect, test } from 'claude-code/testing'
import { UNBOUND_VIEW } from './paneState'
import type { PaneState } from './paneState'
import { cancelUpdateCountdown, runUpdateCountdown } from './countdown'
import { registerBand } from './band'

// A fake $ with an in-memory store and a manual clock: `tick()` fires every live interval once.
function fake(opts: { setThrows?: boolean; everyThrows?: boolean; setGate?: () => Promise<void> } = {}) {
  let entry: { value: unknown; version: number } = { value: { shape: 'pane-v2', value: { view: UNBOUND_VIEW, connected: false } }, version: 1 }
  const timers: { fn: () => void; live: boolean; ms: number }[] = []
  const $ = {
    state: {
      get: async () => entry,
      set: async (_ref: unknown, value: unknown) => {
        if (opts.setThrows) throw new Error('store down')
        await opts.setGate?.()
        entry = { value, version: entry.version + 1 }
        return { isSet: true, version: entry.version }
      },
    },
    clock: {
      every: (ms: number, fn: () => void) => {
        if (opts.everyThrows) throw new Error('no timers')
        const t = { fn, live: true, ms }
        timers.push(t)
        return { cancel: () => void (t.live = false) }
      },
    },
  } as never
  const current = (): PaneState => {
    const v = entry.value as { value?: PaneState }
    return (v.value ?? v) as PaneState
  }
  const flush = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve()
  }
  const tick = async () => {
    for (const t of timers) if (t.live) t.fn()
    await flush()
  }
  return { $, current, tick, flush, timers, liveTimers: () => timers.filter(t => t.live).length, entry: () => entry }
}

// Track settlement without awaiting, so a test can assert "not yet".
function track(p: Promise<boolean>) {
  const r: { v?: boolean } = {}
  void p.then(v => void (r.v = v))
  return r
}

test('the full 10s with no interaction resolves true (install) and clears the entry and timer', async () => {
  const f = fake()
  const r = track(runUpdateCountdown(f.$, '0.5.0'))
  await f.flush()
  expect(f.current().updateCountdown).toEqual({ version: '0.5.0', secondsLeft: 10 })
  expect(f.liveTimers()).toBe(1)
  await f.tick()
  expect(f.current().updateCountdown?.secondsLeft).toBe(9)
  for (let i = 0; i < 8; i++) await f.tick()
  expect(r.v).toBeUndefined()
  expect(f.current().updateCountdown?.secondsLeft).toBe(1)
  await f.tick()
  expect(r.v).toBe(true)
  expect(f.current().updateCountdown).toBeUndefined()
  expect(f.liveTimers()).toBe(0)
})

test('Cancel before 10s resolves false (keep current), clears the entry and stops the timer', async () => {
  const f = fake()
  const r = track(runUpdateCountdown(f.$, '0.5.0'))
  await f.flush()
  await f.tick()
  await f.tick()
  expect(r.v).toBeUndefined()
  cancelUpdateCountdown()
  await f.flush()
  expect(r.v).toBe(false)
  expect(f.current().updateCountdown).toBeUndefined()
  expect(f.liveTimers()).toBe(0)
})

test('after resolution a late Cancel is a no-op and the result stays', async () => {
  const f = fake()
  const r = track(runUpdateCountdown(f.$, '0.5.0'))
  await f.flush()
  for (let i = 0; i < 10; i++) await f.tick()
  expect(r.v).toBe(true)
  cancelUpdateCountdown()
  await f.flush()
  expect(r.v).toBe(true)
  expect(f.current().updateCountdown).toBeUndefined()
})

test('a blank latest shows "a new version" instead of an empty name', async () => {
  const f = fake()
  const r = track(runUpdateCountdown(f.$, ''))
  await f.flush()
  expect(f.current().updateCountdown?.version).toBe('a new version')
  cancelUpdateCountdown()
  await f.flush()
  expect(r.v).toBe(false)
})

test('non-wedging: if the pane store throws, it still resolves true at once', async () => {
  const f = fake({ setThrows: true })
  const r = track(runUpdateCountdown(f.$, '0.5.0'))
  await f.flush()
  expect(r.v).toBe(true)
  expect(f.liveTimers()).toBe(0)
})

test('non-wedging: if the timer cannot start, it still resolves true and clears the entry', async () => {
  const f = fake({ everyThrows: true })
  const r = track(runUpdateCountdown(f.$, '0.5.0'))
  await f.flush()
  expect(r.v).toBe(true)
  expect(f.current().updateCountdown).toBeUndefined()
})

test('backstop: a countdown whose clock never ticks is settled true by the ~11s real-time timer, which cleans up', async () => {
  const g = globalThis as any
  const realSet = g.setTimeout
  const realClear = g.clearTimeout
  const captured: { fn: () => void; ms: number }[] = []
  const cleared: unknown[] = []
  const handleId = { backstop: true }
  try {
    g.setTimeout = (fn: () => void, ms: number) => {
      captured.push({ fn, ms })
      return handleId
    }
    g.clearTimeout = (id: unknown) => void cleared.push(id)
    const f = fake() // its clock.every registers a timer but the test never ticks it
    const r = track(runUpdateCountdown(f.$, '0.5.0'))
    await f.flush()
    expect(captured.length).toBe(1)
    expect(captured[0]!.ms).toBeGreaterThanOrEqual(10500)
    expect(captured[0]!.ms).toBeLessThanOrEqual(12000)
    expect(f.current().updateCountdown).toEqual({ version: '0.5.0', secondsLeft: 10 })
    expect(r.v).toBeUndefined()
    captured[0]!.fn() // the backstop fires
    await f.flush()
    expect(r.v).toBe(true)
    expect(f.current().updateCountdown).toBeUndefined()
    expect(f.liveTimers()).toBe(0)
    expect(cleared).toContain(handleId)
  } finally {
    g.setTimeout = realSet
    g.clearTimeout = realClear
  }
})

test('the band draws the countdown and its Cancel press resolves the awaiting launch with false', async () => {
  const f = fake()
  const r = track(runUpdateCountdown(f.$, '0.5.0'))
  await f.flush()
  // Capture the band's handler from this module graph, so the cancel it calls is the one the
  // countdown registered, then press the Cancel button from the tree it returns.
  let handler: any
  registerBand(((_ev: string, _opts: object, h: unknown) => void (handler = h)) as any)
  const Part = (p: any) => p.children
  const Btn = (p: any) => ({ label: p.children, onPress: p.onPress })
  const hand: any = {
    state: { get: async () => f.entry() },
    ui: { resolve: () => ({ Box: Part, Button: Btn, Text: Part, Link: Part }), toast: async () => undefined, panes: async () => [] },
    session: { cwd: async () => '' },
  }
  const ev = { plugin: 'vibe-web', component: 'AbovePrompt', surface: 'desktop', props: { hasSurvey: false } }
  const find = (node: any, label: string): any => {
    if (!node || typeof node !== 'object') return undefined
    if (Array.isArray(node)) return node.map(c => find(c, label)).find(Boolean)
    return [node.label].flat().join('') === label ? node : undefined
  }
  const tree = await handler(hand, ev, () => 'NEXT')
  expect(JSON.stringify(tree)).toContain('0.5.0 in 10s')
  const cancel = find(tree, 'Cancel')
  expect(cancel).toBeDefined()
  expect(r.v).toBeUndefined()
  await cancel.onPress()
  await f.flush()
  expect(r.v).toBe(false)
  expect(f.current().updateCountdown).toBeUndefined()
})

test('the pane shows the countdown line and a Cancel button', async ($, on) => {
  const state: PaneState = { view: UNBOUND_VIEW, connected: true, updateCountdown: { version: '0.5.0', secondsLeft: 3 } }
  on('state.get', () => ({ value: { value: { shape: 'pane-v2', value: state }, version: 1 } }))
  const ui = await $.ui.mount({
    plugin: 'vibe-web',
    component: 'Pane',
    requestId: 'vibe-web',
    surface: 'desktop',
    props: { title: 'Vibe-testing', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
  })
  const out = (await ui.findAll({ type: 'Text' })).map((n: { text: string }) => n.text).join('\n')
  const keys = (await ui.findAll({ type: 'Button' })).map((b: { key?: string }) => b.key)
  await ui.unmount()
  expect(out).toContain('0.5.0 in 3s')
  expect(keys).toContain('countdown:cancel')
})

test('a second launch during a countdown shares it: one Cancel settles both', async () => {
  const f = fake()
  const a = track(runUpdateCountdown(f.$, '0.5.0'))
  await f.flush()
  await f.tick()
  const b = track(runUpdateCountdown(f.$, '0.5.0'))
  await f.flush()
  expect(f.liveTimers()).toBe(1)
  expect(f.current().updateCountdown?.secondsLeft).toBe(9)
  cancelUpdateCountdown()
  await f.flush()
  expect(a.v).toBe(false)
  expect(b.v).toBe(false)
  expect(f.current().updateCountdown).toBeUndefined()
})

test('a slow store cannot leave a stale entry behind after the countdown settles', async () => {
  const gates: (() => void)[] = []
  let slow = false
  const f = fake({ setGate: () => (slow ? new Promise<void>(open => void gates.push(open)) : Promise.resolve()) })
  const r = track(runUpdateCountdown(f.$, '0.5.0'))
  await f.flush()
  slow = true
  await f.tick() // this write is held by the store
  cancelUpdateCountdown()
  await f.flush()
  expect(r.v).toBe(false) // settling does not wait for the store
  // Release the held writes newest first, the order that used to bring the old number back.
  while (gates.length > 0) {
    gates.pop()!()
    await f.flush()
  }
  expect(f.current().updateCountdown).toBeUndefined()
})

test('without a global setTimeout the session clock is the backstop, even when the store hangs', async () => {
  const g = globalThis as any
  const realSet = g.setTimeout
  try {
    g.setTimeout = undefined
    const f = fake({ setGate: () => new Promise<void>(() => undefined) })
    const r = track(runUpdateCountdown(f.$, '0.5.0'))
    await f.flush()
    expect(f.timers.map(t => t.ms)).toEqual([11000])
    expect(r.v).toBeUndefined()
    await f.tick()
    expect(r.v).toBe(true)
    expect(f.liveTimers()).toBe(0)
  } finally {
    g.setTimeout = realSet
  }
})
