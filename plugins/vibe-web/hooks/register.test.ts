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
// Drives /pvg-vibe-web through the real handler with the guidance already in state; returns the command
// result and every prompt text the deferred submit sent.
async function driveLaunch($: any, on: any, args: string, guidance: string) {
  const submitted: string[] = []
  const lsOk = JSON.stringify({ dependencies: { '@provengo/vibe-testing': { version: '9.9.9' } } })
  on('process.hookEnv', () => ({ value: { CLAUDE_CODE_SESSION_ID: 'sess-launch', CLAUDE_PROJECT_DIR: '/proj' } }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: lsOk, stderr: '' } }))
  on('fs.exists', () => ({ value: false }))
  on('fs.list', () => ({ value: [] }))
  on('fs.read', () => {
    throw new Error('no engine')
  })
  on('state.set', () => ({ value: { version: 1 } }))
  on('state.get', (_: any, e: any) =>
    e?.key === 'guidance'
      ? { value: { value: guidance, version: 1 } }
      : { value: { value: { shape: 'pane-v2', value: { view: UNBOUND_VIEW, connected: false } }, version: 1 } })
  on('prompt.submit', (_: any, e: any) => {
    submitted.push(e.text)
    return { text: e.text }
  })
  const result: any = await $.command.run({ command: 'pvg-vibe-web', args } as any)
  await sleep(50)
  await settleAll()
  return { result, submitted }
}

const MARKER = "----- The person's request -----"

test('launch delivers the guidance as hidden command context, not in any visible text', async ($, on) => {
  const { result, submitted } = await driveLaunch($, on, 'scan my site', 'GUIDE-BODY')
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
