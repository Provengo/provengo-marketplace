import { expect, test } from 'claude-code/testing'
import { briefOnFirstState, pendingSection } from './register'
import type { PaneNeed } from './paneState'
import { UNBOUND_VIEW } from './paneState'

const need = (over: Partial<PaneNeed> = {}): PaneNeed => ({
  id: 'n1',
  kind: 'card',
  suiteId: null,
  title: 'Scan the shop',
  label: "I'll scan the public shop and the admin back office",
  ...over,
})

test('briefOnFirstState submits once for a qualifying view when briefOnOpen', () => {
  let n = 0
  briefOnFirstState(true, { stage: 'scanned', needsYou: [] }, () => void n++)
  expect(n).toBe(1)
})

test('briefOnFirstState does not submit when briefOnOpen is false', () => {
  let n = 0
  briefOnFirstState(false, { stage: 'scanned', needsYou: [need()] }, () => void n++)
  expect(n).toBe(0)
})

test('briefOnFirstState does not submit for a non-qualifying view', () => {
  let n = 0
  briefOnFirstState(true, { stage: 'before-scan', needsYou: [] }, () => void n++)
  expect(n).toBe(0)
})

test('pendingSection returns undefined when nothing is waiting', () => {
  expect(pendingSection([])).toBeUndefined()
})

test('pendingSection lists each pending item, numbered, with the no-nothing-waiting instruction', () => {
  const s = pendingSection([
    need({ id: 'a', label: "I'll save the shop's restore command and your notes" }),
    need({ id: 'b', label: "I'll scan the public shop and the admin back office" }),
  ])
  expect(s).toBeDefined()
  expect(s!.id).toBe('vibe-web:pending')
  expect(s!.scope).toBe('session')
  expect(s!.text).toContain("1. I'll save the shop's restore command and your notes")
  expect(s!.text).toContain("2. I'll scan the public shop and the admin back office")
  expect(s!.text).toContain('Do not tell the person that nothing is waiting')
  expect(s!.text).toContain('list_pending_cards')
  expect(s!.text).toContain('answer_card')
})

test('pendingSection falls back to the title when a need has no label', () => {
  const s = pendingSection([need({ label: '', title: 'Approve the run' })])
  expect(s!.text).toContain('1. Approve the run')
})

test('session.start registers the command and passes the event through', async ($, on) => {
  const names: string[] = []
  let registered = ''
  on('command.register', (_, e) => {
    registered = (e as { name: string }).name
    names.push(registered)
    return { value: { command: registered } }
  })
  // The stand-in returns a sentinel: it must survive the pass-through.
  on('session.start', (_, e) => ({ cwd: e.cwd, sentinel: 'kept' }) as never)

  const result = await $.session.start({
    cwd: '/',
    surface: 'desktop',
    isInteractive: true,
  })

  expect(names).toEqual(['pvg-vibe-web', 'pvg-vibe-stop'])
  expect((result as { sentinel?: string }).sentinel).toBe('kept')
})

test('prompt.submit passes the prompt through unchanged when hookEnv throws', async ($, on) => {
  on('process.hookEnv', () => {
    throw new Error('no env')
  })
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  const r = await $.prompt.submit({ text: 'hello', wait: false, origin: { kind: 'composer' }, attachments: [] } as any)
  expect((r as any).text).toBe('hello')
})

// Lets fire-and-forget work finish: a run of microtask turns.
async function settleAll() {
  for (let i = 0; i < 200; i++) await Promise.resolve()
}

// A project with a live engine: the belt takes the rebind path, which runs the engine's bind
// command once per reconnect (counted via process.run). `env.sid` is the current session id.
function seedLiveProject(on: any, env: { sid: string; gone?: boolean; unreadable?: boolean }) {
  const runs: unknown[] = []
  on('process.hookEnv', () => ({ value: { CLAUDE_CODE_SESSION_ID: env.sid, CLAUDE_PROJECT_DIR: '/proj' } }))
  on('fs.exists', (_: any, e: any) => ({ value: !(env.gone && String(e.path).endsWith('engine.json')) }))
  on('fs.read', () => {
    if (env.unreadable) throw new Error('no engine')
    return { value: JSON.stringify({ port: 4517, token: 'tok' }) }
  })
  on('http.fetch', () => ({ value: { status: 200, ok: true, headers: {}, text: '{}' } }))
  // The pane atom as the watch leaves it when it is not connected.
  on('state.get', () => ({ value: { value: { shape: 'pane-v2', value: { view: UNBOUND_VIEW, connected: false } }, version: 1 } }))
  on('process.run', (_: any, e: any) => {
    runs.push(e)
    return { value: { exitCode: 0, stdout: '', stderr: '' } }
  })
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  return runs
}

const plain = (text: string) => ({ text, wait: false, origin: { kind: 'composer' }, attachments: [] }) as any

test('concurrent reconnect callers share one in-flight reconnect (single bind)', async ($, on) => {
  const env = { sid: 'sess-solo' }
  const runs = seedLiveProject(on, env)
  await $.prompt.submit(plain('solo'))
  await settleAll()
  const perReconnect = runs.length
  expect(perReconnect).toBeGreaterThan(0)
  env.sid = 'sess-latch'
  await Promise.all([$.prompt.submit(plain('a')), $.prompt.submit(plain('b'))])
  await settleAll()
  // Two concurrent callers did the work of one, not two.
  expect(runs.length).toBe(perReconnect * 2)
})

const sleep = (ms: number) =>
  new Promise(r => (globalThis as unknown as { setTimeout(fn: () => void, ms: number): unknown }).setTimeout(() => r(undefined), ms))

test('a healthy engine whose watch is not connected yet does not rebind within the same session', async ($, on) => {
  const env = { sid: 'sess-healthy' }
  const runs = seedLiveProject(on, env)
  await $.prompt.submit(plain('first'))
  await settleAll()
  const afterFirst = runs.length
  expect(afterFirst).toBeGreaterThan(0)
  // The pane atom says connected=false (watch starting / in backoff) but the engine is up: leave the watch alone.
  await sleep(2100)
  await $.prompt.submit(plain('later'))
  await settleAll()
  expect(runs.length).toBe(afterFirst)
})

test('an engine that is really gone re-fires the belt within the same session id, throttled', async ($, on) => {
  const env: { sid: string; gone?: boolean } = { sid: 'sess-same' }
  const runs = seedLiveProject(on, env)
  await $.prompt.submit(plain('first'))
  await settleAll()
  const afterFirst = runs.length
  expect(afterFirst).toBeGreaterThan(0)
  env.gone = true
  // Straight after an attempt: throttled, no repeat.
  await $.prompt.submit(plain('immediately after'))
  await settleAll()
  expect(runs.length).toBe(afterFirst)
  await sleep(2100)
  await $.prompt.submit(plain('after /clear'))
  await settleAll()
  expect(runs.length).toBeGreaterThan(afterFirst)
})

test('a failed re-fire is throttled: repeated prompts do not repeat the engine start', async ($, on) => {
  const env = { sid: 'sess-fail', gone: true, unreadable: true }
  const runs = seedLiveProject(on, env)
  // The autoload cannot find a live engine afterwards: startAndBind fails, reconnect never succeeds.
  await $.prompt.submit(plain('a'))
  await settleAll()
  const afterFirst = runs.length
  await $.prompt.submit(plain('b'))
  await $.prompt.submit(plain('c'))
  await settleAll()
  expect(runs.length).toBe(afterFirst)
})
test('after /pvg-vibe-stop neither a new session id nor a lost binding restarts the backend', async ($, on) => {
  const env: { sid: string; gone?: boolean } = { sid: 'sess-stop-1', gone: true }
  const runs = seedLiveProject(on, env)
  on('command.run', () => ({ text: 'stopped' }))
  await $.command.run({ command: 'pvg-vibe-stop', args: '' } as any)
  await settleAll()
  const afterStop = runs.length
  env.sid = 'sess-stop-2'
  await $.prompt.submit(plain('after /clear'))
  await settleAll()
  expect(runs.length).toBe(afterStop)
})

// Drives /pvg-vibe-web through the real handler AND the real engine-start path: the engine "starts",
// engine.json is readable, bind succeeds, and the engine serves its guidance over http. State is stateful,
// so the guidance in the result comes from what executeLaunch actually stored. Returns the command result,
// every prompt text the deferred submit sent, and a compose() that runs prompt.compose and lists section ids.
async function driveLaunch($: any, on: any, args: string, guidance: string, opts: { submitFails?: boolean } = {}) {
  const submitted: string[] = []
  const store = new Map<string, unknown>()
  const lsOk = JSON.stringify({ dependencies: { '@achiyae/vibe-testing': { version: '9.9.9' } } })
  on('process.hookEnv', () => ({ value: { CLAUDE_CODE_SESSION_ID: 'sess-launch', CLAUDE_PROJECT_DIR: '/proj' } }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: lsOk, stderr: '' } }))
  on('fs.exists', () => ({ value: false }))
  on('fs.list', () => ({ value: [] }))
  on('fs.read', () => ({ value: JSON.stringify({ port: 4517, token: 'tok' }) }))
  on('http.fetch', () => ({
    value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ guidance }) },
  }))
  const toasts: unknown[] = []
  on('ui.toast', (_: any, e: any) => {
    toasts.push(e)
    return { value: undefined }
  })
  on('state.set', (_: any, e: any) => {
    store.set(e.key, e.value)
    return { value: { version: 1 } }
  })
  on('state.get', (_: any, e: any) =>
    e?.key === 'guidance'
      ? { value: { value: store.get('guidance') ?? '', version: 1 } }
      : { value: { value: { shape: 'pane-v2', value: { view: UNBOUND_VIEW, connected: false } }, version: 1 } })
  on('prompt.submit', (_: any, e: any) => {
    submitted.push(e.text)
    if (opts.submitFails) throw new Error('submit refused')
    return { text: e.text }
  })
  on('prompt.compose', () => ({ sections: [] }))
  const result: any = await $.command.run({ command: 'pvg-vibe-web', args } as any)
  await sleep(50)
  await settleAll()
  const compose = async (): Promise<string[]> => {
    const out: any = await $.prompt.compose({ promptModel: 'test-model', outputStyle: null, tools: [], traits: [], surfaces: [] } as any)
    return (out.sections as { id: string }[]).map(s => s.id)
  }
  return { result, submitted, compose, store, toasts }
}

const MARKER = "----- The person's request -----"
const GUIDE_SECTION = 'vibe-web:assistant'

test('launch (real engine-start path) delivers the stored guidance as hidden command context, bare request submitted', async ($, on) => {
  const { result, submitted, store } = await driveLaunch($, on, 'scan my site', 'GUIDE-BODY')
  // The guidance was stored by executeLaunch from the engine response, not injected by the stub.
  expect(store.get('guidance')).toBe('GUIDE-BODY')
  expect(result.context).toEqual(['GUIDE-BODY'])
  expect(String(result.text)).not.toContain('GUIDE-BODY')
  expect(String(result.text)).not.toContain(MARKER)
  expect(submitted).toEqual(['scan my site'])
})

test('launch with no request adds no guidance context and submits nothing', async ($, on) => {
  const { result, submitted } = await driveLaunch($, on, '', 'GUIDE-BODY')
  expect(result.context).toBeUndefined()
  expect(submitted).toEqual([])
})

test('single delivery: the first compose after a launch skips the guidance section, the next prompt gets it', async ($, on) => {
  const { result, compose } = await driveLaunch($, on, 'scan my site', 'GUIDE-BODY')
  expect(result.context).toEqual(['GUIDE-BODY'])
  expect(await compose()).not.toContain(GUIDE_SECTION)
  expect(await compose()).toContain(GUIDE_SECTION)
})

test('a failed submit keeps the dedup: the guidance already went as context, so compose still skips it once', async ($, on) => {
  const { result, submitted, compose, toasts } = await driveLaunch($, on, 'scan my site', 'GUIDE-BODY', { submitFails: true })
  expect(result.context).toEqual(['GUIDE-BODY'])
  expect(submitted).toEqual(['scan my site'])
  // The failure was surfaced (toast), and it did not clear the dedup.
  expect(toasts.length).toBe(1)
  expect(await compose()).not.toContain(GUIDE_SECTION)
  expect(await compose()).toContain(GUIDE_SECTION)
})

// ---- /pvg-vibe-stop through the engine-control API, with the CLI as the unreachable fallback ----

type Fetched = { url: string; method?: string; headers?: Record<string, string>; body?: string }

// Drives /pvg-vibe-stop. `reply` is the control API's answer (a string body) or 'down' for an unreachable engine.
async function driveStop($: any, on: any, args: string, reply: string | 'down', cliStdout = 'Engine stopped\n', cliExit = 0) {
  const fetched: Fetched[] = []
  const runs: string[][] = []
  // two engines run, on 4517 and 4519; each still answers one health probe after the stop
  const answers: Record<string, number> = { '4517': 1, '4519': 1 }
  let stopping = false
  on('process.hookEnv', () => ({ value: { CLAUDE_CODE_SESSION_ID: 'sess-stop', CLAUDE_PROJECT_DIR: '/proj' } }))
  on('state.get', () => ({ value: { value: undefined, version: 0 } }))
  on('fs.read', () => ({ value: JSON.stringify({ port: 4517, token: 'tok' }) }))
  on('http.fetch', (_: any, e: any) => {
    fetched.push({ url: e.url, ...(e.init ?? e) })
    if (reply === 'down') throw new Error('ECONNREFUSED')
    if (!e.url.endsWith('/api/engine/control')) {
      const port = String(new URL(e.url).port)
      if (!(port in answers) || (stopping && answers[port]!-- <= 0)) throw new Error('ECONNREFUSED')
      return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ pid: 1, version: '0.5.7' }) } }
    }
    stopping = true
    return { value: { status: 200, ok: true, headers: {}, text: reply } }
  })
  on('process.run', (_: any, e: any) => {
    runs.push(e.argv)
    return { value: { exitCode: cliExit, stdout: cliStdout, stderr: '' } }
  })
  const result: any = await $.command.run({ command: 'pvg-vibe-stop', args } as any)
  return { result, fetched, runs }
}

const controlBodies = (f: Fetched[]) => f.filter(x => x.url.endsWith('/api/engine/control')).map(x => JSON.parse(x.body ?? '{}'))

test('/pvg-vibe-stop posts {op:stop,all:false,force:false} with the bearer token when the engine is reachable', async ($, on) => {
  const { result, fetched, runs } = await driveStop($, on, '', JSON.stringify({ ok: true }))
  expect(controlBodies(fetched)).toEqual([{ op: 'stop', all: false, force: false }])
  expect(fetched[0]!.url).toBe('http://127.0.0.1:4517/api/engine/control')
  expect(fetched[0]!.method).toBe('POST')
  expect(fetched[0]!.headers?.Authorization).toBe('Bearer tok')
  expect(runs).toEqual([])
  // answered only once the engine no longer answers
  expect(fetched.filter(x => x.url === 'http://127.0.0.1:4517/api/health').length).toBe(2)
  expect(String(result.text)).toBe('The Vibe-testing engine for /proj is down.')
})

test('/pvg-vibe-stop --all --force posts {op:stop,all:true,force:true}', async ($, on) => {
  const { result, fetched, runs } = await driveStop($, on, '--all --force', JSON.stringify({ ok: true }))
  expect(controlBodies(fetched)).toEqual([{ op: 'stop', all: true, force: true }])
  expect(String(result.text)).toBe('All 2 Vibe-testing engines are down.')
  expect(runs).toEqual([])
})

test('/pvg-vibe-stop reports agents-active with the same copy as the CLI refusal', async ($, on) => {
  const { result, runs } = await driveStop($, on, '', JSON.stringify({ ok: false, reason: 'agents-active', engines: ['/proj'], count: 1 }))
  expect(String(result.text)).toContain('has a test running; nothing was stopped')
  expect(String(result.text)).toContain('--force')
  expect(runs).toEqual([])
})

test('/pvg-vibe-stop falls back to the provengo-vibe stop CLI when the engine is unreachable, and reports via stopMessage', async ($, on) => {
  const { result, runs } = await driveStop($, on, '--force', 'down')
  expect(runs.length).toBe(1)
  expect(runs[0]!.join(' ')).toContain('provengo-vibe stop --project /proj --force')
  expect(String(result.text)).toBe('Shut down the backend for /proj.')
})

test('/pvg-vibe-stop fallback reports "none running" when the CLI says nothing was running', async ($, on) => {
  const { result } = await driveStop($, on, '', 'down', 'Engine was not running\n')
  expect(String(result.text)).toBe('No Vibe-testing backend is running.')
})

// ---- autoload during a fleet restart: wait for the engine, never start a competitor ----

// A project whose engine is down; `until` is the restarting marker's deadline (null = no marker).
// `liveAfterMs` flips the health probe to ok that long after the first probe (null = never).
function seedRestartGap(on: any, env: { sid: string; until: number | null; liveAfterMs: number | null }) {
  const runs: string[][] = []
  let firstProbe: number | null = null
  on('process.hookEnv', () => ({ value: { CLAUDE_CODE_SESSION_ID: env.sid, CLAUDE_PROJECT_DIR: '/proj' } }))
  on('fs.exists', () => ({ value: true }))
  on('fs.read', (_: any, e: any) => {
    if (String(e.path).endsWith('restarting.json')) {
      if (env.until === null) throw new Error('ENOENT')
      return { value: JSON.stringify({ until: env.until }) }
    }
    return { value: JSON.stringify({ port: 4517, token: 'tok' }) }
  })
  on('http.fetch', (_: any, e: any) => {
    if (!String(e.url).endsWith('/api/health')) return { value: { status: 200, ok: true, headers: {}, text: '{}' } }
    firstProbe ??= Date.now()
    const up = env.liveAfterMs !== null && Date.now() - firstProbe >= env.liveAfterMs
    return { value: { status: up ? 200 : 503, ok: up, headers: {}, text: '' } }
  })
  on('state.get', () => ({ value: { value: { shape: 'pane-v2', value: { view: UNBOUND_VIEW, connected: false } }, version: 1 } }))
  on('process.run', (_: any, e: any) => {
    runs.push(e.argv)
    return { value: { exitCode: 0, stdout: '', stderr: '' } }
  })
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  return runs
}

const startedAnEngine = (runs: string[][]) => runs.some(a => a.includes('start'))
const boundASession = (runs: string[][]) => runs.some(a => a.includes('bind'))

test('an unexpired restarting marker with no live engine waits, and never starts a competitor engine', async ($, on) => {
  const runs = seedRestartGap(on, { sid: 'sess-wait-1', until: Date.now() + 700, liveAfterMs: null })
  await $.prompt.submit(plain('hello'))
  await settleAll()
  expect(startedAnEngine(runs)).toBe(false)
  expect(boundASession(runs)).toBe(false)
})

test('the wait reconnects (rebinds) once the relaunched engine answers, still without starting one', async ($, on) => {
  const runs = seedRestartGap(on, { sid: 'sess-wait-2', until: Date.now() + 5000, liveAfterMs: 300 })
  await $.prompt.submit(plain('hello'))
  await settleAll()
  expect(startedAnEngine(runs)).toBe(false)
  expect(boundASession(runs)).toBe(true)
})

test('an expired restarting marker autoloads as before', async ($, on) => {
  const runs = seedRestartGap(on, { sid: 'sess-wait-3', until: Date.now() - 1000, liveAfterMs: null })
  await $.prompt.submit(plain('hello'))
  await settleAll()
  expect(startedAnEngine(runs)).toBe(true)
})

test('no restarting marker autoloads as before', async ($, on) => {
  const runs = seedRestartGap(on, { sid: 'sess-wait-4', until: null, liveAfterMs: null })
  await $.prompt.submit(plain('hello'))
  await settleAll()
  expect(startedAnEngine(runs)).toBe(true)
})

test('a long restart does not stall the prompt: it returns within a few seconds and still starts no competitor engine', { timeoutMs: 30_000 }, async ($, on) => {
  const runs = seedRestartGap(on, { sid: 'sess-wait-5', until: Date.now() + 90_000, liveAfterMs: null })
  const t0 = Date.now()
  await $.prompt.submit(plain('hello'))
  const took = Date.now() - t0
  await settleAll()
  expect(took).toBeLessThan(8000)
  expect(startedAnEngine(runs)).toBe(false)
  expect(boundASession(runs)).toBe(false)
  // A later prompt (after the cooldown) still sees the unexpired marker: waits again, never launches.
  await sleep(2100)
  await $.prompt.submit(plain('again'))
  await settleAll()
  expect(startedAnEngine(runs)).toBe(false)
})

test('an update that outlasts the wait does not hold the prompt, and is not started twice', { timeoutMs: 60_000 }, async ($, on) => {
  const starts: any[] = []
  let finish: () => void = () => undefined
  on('process.hookEnv', () => ({ value: { CLAUDE_CODE_SESSION_ID: 'sess-slow-update', CLAUDE_PROJECT_DIR: '/proj' } }))
  on('fs.exists', (_: any, e: any) => ({ value: String(e.path).endsWith('vibe.json') }))
  on('fs.read', () => { throw new Error('none') })
  on('state.get', () => ({ value: { value: { shape: 'pane-v2', value: { view: UNBOUND_VIEW, connected: false } }, version: 1 } }))
  on('process.run', async (_: any, e: any) => {
    if (e.argv.includes('start')) {
      starts.push(e)
      await new Promise<void>(r => (finish = r))
    }
    return { value: { exitCode: 1, stdout: '', stderr: '' } } as any
  })
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  const began = Date.now()
  await $.prompt.submit(plain('one'))
  expect(Date.now() - began).toBeLessThan(25_000)
  await sleep(2100)
  await $.prompt.submit(plain('two'))
  expect(starts.length).toBe(1)
  finish()
  await settleAll()
})

// ---- the engine goes away while the session is open ----

// A project on a live engine whose watch child prints what the test feeds it.
function seedWatchedProject(on: any, env: { sid: string; up: boolean; marker: boolean }) {
  const runs: string[][] = []
  const links: unknown[] = []
  const lines: string[] = []
  let wake: (() => void) | undefined
  on('process.hookEnv', () => ({ value: { CLAUDE_CODE_SESSION_ID: env.sid, CLAUDE_PROJECT_DIR: '/proj' } }))
  on('fs.exists', (_: any, e: any) => ({ value: String(e.path).endsWith('engine.json') ? env.marker : true }))
  on('fs.read', (_: any, e: any) => {
    if (String(e.path).endsWith('restarting.json') || !env.marker) throw new Error('ENOENT')
    return { value: JSON.stringify({ port: 4517, token: 'tok' }) }
  })
  on('http.fetch', () => {
    if (!env.up) throw new Error('ECONNREFUSED')
    return { value: { status: 200, ok: true, headers: {}, text: '{}' } }
  })
  let pane: unknown = { shape: 'pane-v2', value: { view: UNBOUND_VIEW, connected: false } }
  let version = 1
  on('state.get', (_: any, e: any) => (e?.key === 'pane' ? { value: { value: pane, version } } : { value: { value: undefined, version: 0 } }))
  on('state.set', (_: any, e: any) => {
    if (e?.key === 'pane') {
      pane = e.value
      links.push((e.value as { value?: { link?: unknown } }).value?.link)
      version++
    }
    return { value: { isSet: true, version } }
  })
  on('process.open', () => ({ value: { token: 'w' } }))
  on('process.close', () => ({ value: undefined }))
  on('process.end', () => ({ value: undefined }))
  on('process.read', async () => {
    while (lines.length === 0) await new Promise<void>(r => { wake = r })
    return { value: { stream: 'stdout', text: lines.shift()! } }
  })
  on('process.run', (_: any, e: any) => {
    runs.push(e.argv)
    if (e.argv.includes('start')) { env.up = true; env.marker = true }
    return { value: { exitCode: 0, stdout: '', stderr: '' } }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  const say = (view: unknown) => { lines.push(JSON.stringify({ t: 'state', view }) + '\n'); wake?.() }
  return { runs, links, say }
}

test('an engine that dies while the session is open is started again without a prompt', async ($, on) => {
  const env = { sid: 'sess-died', up: true, marker: true }
  const w = seedWatchedProject(on, env)
  await $.prompt.submit(plain('hello'))
  await settleAll()
  expect(startedAnEngine(w.runs)).toBe(false)
  w.say({ ...UNBOUND_VIEW, stage: 'suites' })
  await sleep(50)
  await sleep(2100) // past the throttle of the first reconnect
  env.up = false // killed: it leaves its marker behind
  w.say(UNBOUND_VIEW)
  await sleep(300)
  await settleAll()
  expect(w.links).toContain('reconnecting')
  expect(startedAnEngine(w.runs)).toBe(true)
  // Bringing it back is not the moment to look for updates: that takes longer than the start itself.
  expect(w.runs.find(a => a.includes('start'))).toContain('--no-self-update')
  expect(w.runs.some(a => a.includes('check-update'))).toBe(false)
})

test('an engine shut down on purpose while the session is open is not started again', async ($, on) => {
  const env = { sid: 'sess-shut', up: true, marker: true }
  const w = seedWatchedProject(on, env)
  await $.prompt.submit(plain('hello'))
  await settleAll()
  w.say({ ...UNBOUND_VIEW, stage: 'suites' })
  await sleep(2150)
  env.up = false
  env.marker = false // a clean stop removes it
  w.say(UNBOUND_VIEW)
  await sleep(300)
  await settleAll()
  expect(w.links).toContain('stopped')
  expect(startedAnEngine(w.runs)).toBe(false)
})
