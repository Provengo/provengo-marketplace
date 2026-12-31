import { expect, test } from 'claude-code/testing'
import { read, update } from 'claude-code'
import { paneAtom, UNBOUND_VIEW } from './paneState'
import type { PaneState, PaneView } from './paneState'
import { parseWatchLine, startWatch } from './watch'

const VIEW: PaneView = {
  suites: [{ id: 's1', title: 'Checkout', status: 'running', percent: 40 }],
  needsYou: [],
  workingNow: 1,
  // stage must survive safeView's sanitising so the pane can say "scanning" / "scan done" etc.
  stage: 'scanning',
  attach: { session: true, pane: true, mode: 'engine-run' },
  toolWarning: null,
  siteBugs: 0,
  autopilot: false,
}

test('parseWatchLine parses state, submit and error lines', () => {
  expect(parseWatchLine(JSON.stringify({ t: 'state', view: VIEW }))).toEqual({ t: 'state', view: VIEW })
  const item = { kind: 'message', text: 'hi', id: 'm1', at: '2026-12-19T10:00:00Z' }
  expect(parseWatchLine(` ${JSON.stringify({ t: 'submit', item })}\r`)).toEqual({ t: 'submit', item })
  expect(parseWatchLine('{"t":"error","message":"nope","status":409}')).toEqual({
    t: 'error',
    message: 'nope',
    status: 409,
  })
})

test('parseWatchLine returns null for anything else', () => {
  for (const bad of ['', '   ', '{not json', '[]', 'null', '7', '{"t":"nope"}', '{"t":"state"}', '{"t":"submit"}', '{"t":"error"}']) {
    expect(parseWatchLine(bad)).toBe(null)
  }
})

type Piece = { stream: 'stdout' | 'stderr'; text: string } | { exit: { exitCode: number } }

// A fake $.process that scripts each opened child's output and records stdin writes.
function fakeHost() {
  const opens: { argv: readonly string[]; env?: Record<string, string> }[] = []
  const sent: string[] = []
  const queues: { items: Piece[]; waiters: ((p: Piece) => void)[] }[] = []
  const ended: number[] = []
  const closed: number[] = []
  const emit = (child: number, p: Piece) => {
    const q = queues[child]!
    const w = q.waiters.shift()
    if (w) w(p)
    else q.items.push(p)
  }
  const out = (child: number, text: string) => emit(child, { stream: 'stdout', text })
  const exit = (child: number, exitCode = 1) => emit(child, { exit: { exitCode } })
  const process = {
    open: async (req: { argv: readonly string[]; env?: Record<string, string> }) => {
      opens.push(req)
      queues.push({ items: [], waiters: [] })
      return { token: String(queues.length - 1) }
    },
    read: ({ token }: { token: string }) => {
      const q = queues[Number(token)]!
      const p = q.items.shift()
      return p ? Promise.resolve(p) : new Promise<Piece>(r => q.waiters.push(r))
    },
    send: async ({ text }: { token: string; text: string }) => {
      sent.push(text)
    },
    end: async ({ token }: { token: string }) => {
      ended.push(Number(token))
    },
    close: async ({ token }: { token: string }) => {
      closed.push(Number(token))
    },
    signal: async () => {},
  }
  return { opens, sent, ended, closed, out, exit, process }
}

// The test engine has no state of its own, so the fake carries an in-memory one.
function mkDollar(_base: object, host: ReturnType<typeof fakeHost>, session: string | undefined) {
  const store = new Map<string, { value: unknown; version: number }>()
  const key = (ref: { plugin: string; key: string; id?: string }) => `${ref.plugin}/${ref.key}/${ref.id ?? ''}`
  return {
    process: host.process,
    env: { get: async (n: string) => (n === 'CLAUDE_CODE_SESSION_ID' ? session : undefined) },
    state: {
      get: async (ref: { plugin: string; key: string; id?: string }) => store.get(key(ref)) ?? { value: undefined, version: 0 },
      set: async (ref: { plugin: string; key: string; id?: string }, value: unknown, o?: { ifVersion?: number }) => {
        const cur = store.get(key(ref))
        if (o?.ifVersion !== undefined && o.ifVersion !== (cur?.version ?? 0)) return { isSet: false, version: cur?.version ?? 0 }
        const version = (cur?.version ?? 0) + 1
        store.set(key(ref), { value, version })
        return { isSet: true, version }
      },
    },
  } as never
}
const g = globalThis as unknown as { setTimeout(fn: () => void, ms: number): unknown }
const tick = () => new Promise<void>(r => g.setTimeout(r, 0))
async function settle() {
  for (let i = 0; i < 8; i++) await tick()
}

function timers() {
  const pending: { fn: () => void; ms: number; id: number; live: boolean }[] = []
  return {
    pending,
    setTimeout: (fn: () => void, ms: number) => {
      const t = { fn, ms, id: pending.length, live: true }
      pending.push(t)
      return t.id
    },
    clearTimeout: (id: unknown) => {
      const t = pending[id as number]
      if (t) t.live = false
    },
    fire: () => {
      const t = pending.find(x => x.live)
      if (t) {
        t.live = false
        t.fn()
      }
    },
  }
}

test('watch client: spawns with hostArgv on win32 and the session id in env', async ($, _on) => {
  const host = fakeHost()
  const h = startWatch(mkDollar($, host, 'sess-1'), {
    onSubmit: () => {},
    onError: () => {},
    platform: 'win32',
  })
  await settle()
  expect(host.opens.length).toBe(1)
  expect(host.opens[0]!.argv).toEqual(['cmd', '/c', 'provengo-vibe', 'watch'])
  expect(host.opens[0]!.env).toEqual({ CLAUDE_CODE_SESSION_ID: 'sess-1' })
  h.stop()
})

test('watch client: state updates the atom; malformed lines are skipped; submit and error route', async ($, _on) => {
  const host = fakeHost()
  const submits: unknown[] = []
  const errors: string[] = []
  const d = mkDollar($, host, 's')
  const h = startWatch(d, { onSubmit: i => submits.push(i), onError: m => errors.push(m), platform: 'linux' })
  await settle()
  expect((await read(d, paneAtom)).connected).toBe(false)

  host.out(0, '{garbage\n')
  await settle()
  expect(await read(d, paneAtom)).toEqual({ view: UNBOUND_VIEW, connected: false })

  host.out(0, JSON.stringify({ t: 'state', view: VIEW }) + '\n')
  await settle()
  expect(await read(d, paneAtom)).toEqual({ view: VIEW, connected: true, everConnected: true })

  const item = { kind: 'ask', text: 'why?', id: 'q1', at: 'now' }
  host.out(0, JSON.stringify({ t: 'submit', item }) + '\n' + '{"t":"error","message":"busy"}\n')
  await settle()
  expect(submits).toEqual([item])
  expect(errors).toEqual(['busy'])
  h.stop()
})

test('watch client: onState fires with each state view and a throw does not stop the reader', async ($, _on) => {
  const host = fakeHost()
  const seen: PaneView[] = []
  const submits: unknown[] = []
  const d = mkDollar($, host, 's')
  const h = startWatch(d, {
    onSubmit: i => submits.push(i),
    onError: () => {},
    onState: v => {
      seen.push(v)
      throw new Error('boom')
    },
    platform: 'linux',
  })
  await settle()
  host.out(0, JSON.stringify({ t: 'state', view: VIEW }) + '\n')
  await settle()
  expect(seen).toEqual([VIEW])
  expect(await read(d, paneAtom)).toEqual({ view: VIEW, connected: true, everConnected: true })

  const item = { kind: 'ask', text: 'still here?', id: 'q2', at: 'now' }
  host.out(0, JSON.stringify({ t: 'submit', item }) + '\n')
  await settle()
  expect(submits).toEqual([item])
  h.stop()
})

// Restarting two suites sends several states in one go. Saved side by side, an older one could land last, and the pane
// kept a Restart button whose alert was already answered.
test('watch client: after a burst of states the pane holds the newest one, however slow each save is', async ($, _on) => {
  const host = fakeHost()
  const d = mkDollar($, host, 's') as never as { state: { get: (r: never) => Promise<unknown>; set: (r: never, v: unknown, o?: never) => Promise<unknown> } }
  const get = d.state.get
  let calls = 0
  // The first reads are the slowest, so side-by-side saves finish in the opposite order.
  d.state.get = async r => {
    const wait = Math.max(0, 6 - calls++)
    for (let i = 0; i < wait; i++) await tick()
    return get(r)
  }
  const h = startWatch(d as never, { onSubmit: () => {}, onError: () => {}, platform: 'linux' })
  await settle()
  calls = 0
  const views = [3, 2, 1, 0].map(n => ({ ...VIEW, needsYou: Array.from({ length: n }, (_, i) => ({ id: `a${i}`, kind: 'alert' as const, suiteId: 's1', title: 'Checkout', label: 'stopped' })) }))
  host.out(0, views.map(view => JSON.stringify({ t: 'state', view }) + '\n').join(''))
  for (let i = 0; i < 12; i++) await settle()
  expect((await read(d as never, paneAtom)).view.needsYou).toEqual([])
  h.stop()
})

test('watch client: a line split across chunks is reassembled', async ($, _on) => {
  const host = fakeHost()
  const d = mkDollar($, host, 's')
  const h = startWatch(d, { onSubmit: () => {}, onError: () => {}, platform: 'linux' })
  await settle()
  const line = JSON.stringify({ t: 'state', view: VIEW })
  host.out(0, line.slice(0, 20))
  await settle()
  expect((await read(d, paneAtom)).connected).toBe(false)
  host.out(0, line.slice(20) + '\n')
  await settle()
  expect(await read(d, paneAtom)).toEqual({ view: VIEW, connected: true, everConnected: true })
  h.stop()
})

test('watch client: send writes one JSON line to stdin', async ($, _on) => {
  const host = fakeHost()
  const h = startWatch(mkDollar($, host, 's'), { onSubmit: () => {}, onError: () => {}, platform: 'linux' })
  await settle()
  await h.send({ cmd: 'approve', id: 'a1' })
  expect(host.sent).toEqual(['{"cmd":"approve","id":"a1"}\n'])
  h.stop()
})

test('watch client: exit marks disconnected and restarts after a delay', async ($, _on) => {
  const host = fakeHost()
  const t = timers()
  const d = mkDollar($, host, 's')
  const h = startWatch(d, {
    onSubmit: () => {},
    onError: () => {},
    platform: 'linux',
    setTimeout: t.setTimeout,
    clearTimeout: t.clearTimeout,
  })
  await settle()
  host.out(0, JSON.stringify({ t: 'state', view: VIEW }) + '\n')
  await settle()
  expect((await read(d, paneAtom)).connected).toBe(true)

  host.exit(0)
  await settle()
  expect((await read(d, paneAtom)).connected).toBe(false)
  // Sticky: the pane uses this to say "Engine stopped" rather than the fresh open-a-project line.
  expect(((await read(d, paneAtom)) as PaneState).everConnected).toBe(true)
  expect(host.opens.length).toBe(1)
  expect(t.pending.filter(x => x.live).length).toBe(1)
  t.fire()
  await settle()
  expect(host.opens.length).toBe(2)
  h.stop()
})

// Drives a child that exits straight after each start; returns what the client did.
async function flap(opts: { withState: boolean; upMs?: number }) {
  const host = fakeHost()
  const t = timers()
  const errors: string[] = []
  let clock = 0
  const d = mkDollar({}, host, 's')
  const h = startWatch(d, {
    onSubmit: () => {},
    onError: m => errors.push(m),
    platform: 'linux',
    setTimeout: t.setTimeout,
    clearTimeout: t.clearTimeout,
    now: () => clock,
  })
  for (let i = 0; i < 20; i++) {
    await settle()
    if (host.opens.length <= i) break
    if (opts.withState) host.out(i, JSON.stringify({ t: 'state', view: VIEW }) + '\n')
    await settle()
    clock += opts.upMs ?? 100
    host.exit(i)
    await settle()
    t.fire()
  }
  await settle()
  h.stop()
  return { host, delays: t.pending.map(x => x.ms), errors }
}

test('watch client: restart delay grows to the cap, then stops once with a plain notice', async _ => {
  const { host, delays, errors } = await flap({ withState: false })
  expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 30000])
  expect(host.opens.length).toBe(7)
  expect(errors.length).toBe(1)
  expect(errors[0]).toContain('Vibe-testing')
})

test('watch client: a child that sends one state then dies does not restart at a flat 1s', async _ => {
  const { host, delays, errors } = await flap({ withState: true })
  expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 30000])
  expect(host.opens.length).toBe(7)
  expect(errors.length).toBe(1)
})

test('watch client: staying up 30s resets the delay', async _ => {
  const { delays } = await flap({ withState: true, upMs: 30000 })
  expect(delays.slice(0, 4)).toEqual([1000, 1000, 1000, 1000])
})

test('watch client: a throwing onError at the cap does not escape', async _ => {
  const host = fakeHost()
  const t = timers()
  const d = mkDollar({}, host, 's')
  const h = startWatch(d, {
    onSubmit: () => {},
    onError: () => {
      throw new Error('boom')
    },
    platform: 'linux',
    setTimeout: t.setTimeout,
    clearTimeout: t.clearTimeout,
    now: () => 0,
  })
  for (let i = 0; i < 12; i++) {
    await settle()
    if (host.opens.length > i) host.exit(i)
    await settle()
    t.fire()
  }
  h.stop()
  expect(host.opens.length).toBe(7)
})

test('watch client: a state with a malformed view becomes a safe view', async ($, _on) => {
  const host = fakeHost()
  const d = mkDollar($, host, 's')
  const h = startWatch(d, { onSubmit: () => {}, onError: () => {}, platform: 'linux' })
  await settle()
  host.out(0, '{"t":"state","view":{}}\n')
  await settle()
  const s = await read(d, paneAtom)
  expect(s.connected).toBe(true)
  expect(Array.isArray(s.view.suites)).toBe(true)
  expect(Array.isArray(s.view.needsYou)).toBe(true)
  expect(s.view.attach).toEqual(UNBOUND_VIEW.attach)
  expect(s.view.workingNow).toBe(0)
  expect((s.view as PaneView).toolWarning).toBe(null)
  h.stop()
})

test('watch client: a malformed toolWarning becomes null, a good one passes through', async ($, _on) => {
  const host = fakeHost()
  const d = mkDollar($, host, 's')
  const h = startWatch(d, { onSubmit: () => {}, onError: () => {}, platform: 'linux' })
  await settle()
  host.out(0, '{"t":"state","view":{"toolWarning":{"detail":7}}}\n')
  await settle()
  expect(((await read(d, paneAtom)).view as PaneView).toolWarning).toBe(null)
  host.out(0, '{"t":"state","view":{"toolWarning":{"id":"provengo","ok":false,"detail":"Provengo is not installed."}}}\n')
  await settle()
  expect(((await read(d, paneAtom)).view as PaneView).toolWarning).toEqual({ id: 'provengo', ok: false, detail: 'Provengo is not installed.' })
  h.stop()
})

test('watch client: autopilot passes through only when exactly true', async ($, _on) => {
  const host = fakeHost()
  const d = mkDollar($, host, 's')
  const h = startWatch(d, { onSubmit: () => {}, onError: () => {}, platform: 'linux' })
  await settle()
  host.out(0, '{"t":"state","view":{"autopilot":true}}\n')
  await settle()
  expect(((await read(d, paneAtom)).view as PaneView).autopilot).toBe(true)
  host.out(0, '{"t":"state","view":{"autopilot":"yes"}}\n')
  await settle()
  expect(((await read(d, paneAtom)).view as PaneView).autopilot).toBe(false)
  h.stop()
})

test('watch client: update passes through only as {version}, and clears the restart confirmation once gone', async ($, _on) => {
  const host = fakeHost()
  const d = mkDollar($, host, 's')
  const h = startWatch(d, { onSubmit: () => {}, onError: () => {}, platform: 'linux' })
  await settle()
  host.out(0, '{"t":"state","view":{"update":{"version":"0.5.0"}}}\n')
  await settle()
  expect(((await read(d, paneAtom)).view as PaneView).update).toEqual({ version: '0.5.0' })
  host.out(0, '{"t":"state","view":{"update":{"version":7}}}\n')
  await settle()
  expect(((await read(d, paneAtom)).view as PaneView).update).toBeUndefined()
  h.stop()
})

test('watch client: a still-pending update keeps the restart confirmation; a gone update clears it', async ($, _on) => {
  const host = fakeHost()
  const d = mkDollar($, host, 's')
  const h = startWatch(d, { onSubmit: () => {}, onError: () => {}, platform: 'linux' })
  await settle()
  await update(d, paneAtom, (s: PaneState) => ({ ...s, updateRestart: { phase: 'restarting' as const } }))
  host.out(0, '{"t":"state","view":{"update":{"version":"0.5.0"}}}\n')
  await settle()
  expect(((await read(d, paneAtom)) as PaneState).updateRestart).toEqual({ phase: 'restarting' })
  host.out(0, '{"t":"state","view":{}}\n')
  await settle()
  expect(((await read(d, paneAtom)) as PaneState).updateRestart).toBeUndefined()
  h.stop()
})
test('watch client: a restarting note older than the restart window reverts to the plain note while an update is still reported', async ($, _on) => {
  const host = fakeHost()
  const d = mkDollar($, host, 's')
  let clock = 1_000_000
  const h = startWatch(d, { onSubmit: () => {}, onError: () => {}, platform: 'linux', now: () => clock })
  await settle()
  await update(d, paneAtom, (s: PaneState) => ({ ...s, updateRestart: { phase: 'restarting' as const, since: clock } }))
  clock += 89_000
  host.out(0, '{"t":"state","view":{"update":{"version":"0.5.0"}}}\n')
  await settle()
  expect(((await read(d, paneAtom)) as PaneState).updateRestart).toMatchObject({ phase: 'restarting' })
  clock += 2_000
  host.out(0, '{"t":"state","view":{"update":{"version":"0.5.0"}}}\n')
  await settle()
  expect(((await read(d, paneAtom)) as PaneState).updateRestart).toBeUndefined()
  // A fresh press starts a new window; success (update gone) still clears it.
  await update(d, paneAtom, (s: PaneState) => ({ ...s, updateRestart: { phase: 'restarting' as const, since: clock } }))
  host.out(0, '{"t":"state","view":{}}\n')
  await settle()
  expect(((await read(d, paneAtom)) as PaneState).updateRestart).toBeUndefined()
  h.stop()
})
test('watch client: the restarting note expires on its own timer even when no new state line arrives', async ($, _on) => {
  const host = fakeHost()
  const t = timers()
  const d = mkDollar($, host, 's')
  let clock = 1_000_000
  const h = startWatch(d, { onSubmit: () => {}, onError: () => {}, platform: 'linux', now: () => clock, setTimeout: t.setTimeout, clearTimeout: t.clearTimeout })
  await settle()
  host.out(0, '{"t":"state","view":{"update":{"version":"0.5.0"}}}\n')
  await settle()
  const since = clock
  await update(d, paneAtom, (s: PaneState) => ({ ...s, updateRestart: { phase: 'restarting' as const, since } }))
  h.armRestartExpiry(since)
  const armed = t.pending.filter(x => x.live)
  expect(armed.length).toBe(1)
  expect(armed[0]!.ms).toBe(90_000)
  clock += 91_000
  t.fire() // no new state message is delivered
  await settle()
  expect(((await read(d, paneAtom)) as PaneState).updateRestart).toBeUndefined()
  expect(((await read(d, paneAtom)) as PaneState).view.update).toEqual({ version: '0.5.0' })
  // Normal path: a state with no update hides it; the timer then changes nothing.
  await update(d, paneAtom, (s: PaneState) => ({ ...s, updateRestart: { phase: 'restarting' as const, since: clock } }))
  h.armRestartExpiry(clock)
  host.out(0, '{"t":"state","view":{}}\n')
  await settle()
  expect(((await read(d, paneAtom)) as PaneState).updateRestart).toBeUndefined()
  // stop() clears a pending timer.
  h.armRestartExpiry(clock)
  h.stop()
  expect(t.pending.filter(x => x.live).length).toBe(0)
})
test('watch client: a remount while already restarting re-arms the expiry so the note still reverts', async ($, _on) => {
  const host = fakeHost()
  const t = timers()
  const d = mkDollar($, host, 's')
  let clock = 1_000_000
  const since = clock - 30_000
  await update(d, paneAtom, (s: PaneState) => ({ ...s, view: { ...s.view, update: { version: '0.5.0' } }, updateRestart: { phase: 'restarting' as const, since } }))
  const h = startWatch(d, { onSubmit: () => {}, onError: () => {}, platform: 'linux', now: () => clock, setTimeout: t.setTimeout, clearTimeout: t.clearTimeout })
  await settle()
  const armed = t.pending.filter(x => x.live)
  expect(armed.length).toBe(1)
  expect(armed[0]!.ms).toBe(60_000)
  clock += 61_000
  t.fire() // no state message was delivered
  await settle()
  expect(((await read(d, paneAtom)) as PaneState).updateRestart).toBeUndefined()
  // A remount that is stopped straight away leaves no live timer.
  await update(d, paneAtom, (s: PaneState) => ({ ...s, updateRestart: { phase: 'restarting' as const, since: clock } }))
  const h2 = startWatch(d, { onSubmit: () => {}, onError: () => {}, platform: 'linux', now: () => clock, setTimeout: t.setTimeout, clearTimeout: t.clearTimeout })
  await settle()
  expect(t.pending.filter(x => x.live).length).toBe(1)
  h2.stop()
  h.stop()
  expect(t.pending.filter(x => x.live).length).toBe(0)
})
test('watch client: siteBugs is coerced to a safe count', async ($, _on) => {
  const host = fakeHost()
  const d = mkDollar($, host, 's')
  const h = startWatch(d, { onSubmit: () => {}, onError: () => {}, platform: 'linux' })
  await settle()
  host.out(0, '{"t":"state","view":{"siteBugs":3}}\n')
  await settle()
  expect(((await read(d, paneAtom)).view as PaneView).siteBugs).toBe(3)
  host.out(0, '{"t":"state","view":{"siteBugs":"nope"}}\n')
  await settle()
  expect(((await read(d, paneAtom)).view as PaneView).siteBugs).toBe(0)
  host.out(0, '{"t":"state","view":{"siteBugs":-2}}\n')
  await settle()
  expect(((await read(d, paneAtom)).view as PaneView).siteBugs).toBe(0)
  h.stop()
})

test('watch client: stop sets disconnected and silences late messages', async ($, _on) => {
  const host = fakeHost()
  const d = mkDollar($, host, 's')
  const submits: unknown[] = []
  const h = startWatch(d, { onSubmit: i => submits.push(i), onError: () => {}, platform: 'linux' })
  await settle()
  host.out(0, JSON.stringify({ t: 'state', view: VIEW }) + '\n')
  await settle()
  h.stop()
  await settle()
  expect((await read(d, paneAtom)).connected).toBe(false)
  host.out(0, JSON.stringify({ t: 'submit', item: { kind: 'message', text: 'x', id: 'i', at: 'n' } }) + '\n')
  await settle()
  expect(submits).toEqual([])
})

test('watch client: replacing a handle stops the old child before the new one opens', async ($, _on) => {
  const host = fakeHost()
  const d = mkDollar($, host, 's')
  const first = startWatch(d, { onSubmit: () => {}, onError: () => {}, platform: 'linux' })
  await settle()
  first.stop()
  const second = startWatch(d, { onSubmit: () => {}, onError: () => {}, platform: 'linux' })
  await settle()
  expect(host.ended).toEqual([0])
  expect(host.opens.length).toBe(2)
  second.stop()
})

test('watch client: a child that never ends a line cannot grow the buffer without bound', async ($, _on) => {
  const host = fakeHost()
  const d = mkDollar($, host, 's')
  const h = startWatch(d, { onSubmit: () => {}, onError: () => {}, platform: 'linux' })
  await settle()
  for (let i = 0; i < 5; i++) host.out(0, 'x'.repeat(400000))
  await settle()
  host.out(0, '\n' + JSON.stringify({ t: 'state', view: VIEW }) + '\n')
  await settle()
  expect(await read(d, paneAtom)).toEqual({ view: VIEW, connected: true, everConnected: true })
  h.stop()
})
test('watch client: stop ends the child and cancels a pending restart', async ($, _on) => {
  const host = fakeHost()
  const t = timers()
  const h = startWatch(mkDollar($, host, 's'), {
    onSubmit: () => {},
    onError: () => {},
    platform: 'linux',
    setTimeout: t.setTimeout,
    clearTimeout: t.clearTimeout,
  })
  await settle()
  host.exit(0)
  await settle()
  h.stop()
  t.fire()
  await settle()
  expect(host.opens.length).toBe(1)
  expect(t.pending.some(x => x.live)).toBe(false)
})

