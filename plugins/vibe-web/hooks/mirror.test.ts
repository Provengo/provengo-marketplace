import { expect, test } from 'claude-code/testing'
import { isMainTurn, isPluginOrigin, mirrorPost } from './mirror'

test('mirrorPost picks the route and skips blank text', () => {
  expect(mirrorPost('assistant', 'hi')).toEqual({ path: '/api/mirror/assistant', body: { text: 'hi' } })
  expect(mirrorPost('user', 'yo')).toEqual({ path: '/api/mirror/user', body: { text: 'yo' } })
  expect(mirrorPost('user', '')).toBe(null)
  expect(mirrorPost('user', '  ')).toBe(null)
})

test('isPluginOrigin is true only for a plugin-raised submit', () => {
  expect(isPluginOrigin({ origin: { kind: 'plugin' } })).toBe(true)
  expect(isPluginOrigin({ origin: { kind: 'composer' } })).toBe(false)
})

test('isMainTurn is false for a sub-agent turn', () => {
  expect(isMainTurn({})).toBe(true)
  expect(isMainTurn({ agentId: 'a1' })).toBe(false)
})

// Lets the fire-and-forget post finish: a run of microtask turns.
async function settle() {
  for (let i = 0; i < 50; i++) await Promise.resolve()
}

const DISCOVERY = JSON.stringify({ port: 4517, token: 'tok' })
type Call = { url: string; init: any }

function seed($: any, on: any, opts: { discovery?: string | null; fail?: boolean; status?: number; bound?: boolean } = {}) {
  const calls: Call[] = []
  on('state.get', () => ({ value: { value: opts.bound === false ? undefined : '/proj', version: 1 } }))
  on('fs.read', () => {
    if (opts.discovery === null) throw new Error('gone')
    return { value: opts.discovery ?? DISCOVERY }
  })
  on('http.fetch', (_: any, e: any) => {
    calls.push({ url: e.url, init: e })
    if (opts.fail) throw new Error('down')
    return { value: { status: opts.status ?? 200, ok: (opts.status ?? 200) < 300, headers: {}, text: '{}' } }
  })
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }))
  return calls
}

const submit = (origin: any) => ({ text: 'hello', wait: false, origin, attachments: [] })

test('a main turn.complete posts the assistant reply with the bearer', async ($, on) => {
  const calls = seed($, on)
  await $.turn.complete({ answer: 'done', reason: 'answer', durationMs: 1, isAborted: false, turnId: 't1' } as any)
  await settle()
  expect(calls.length).toBe(1)
  expect(calls[0]!.url).toBe('http://127.0.0.1:4517/api/mirror/assistant')
  expect(JSON.stringify(calls[0]!.init)).toContain('Bearer tok')
})

test('a sub-agent turn.complete posts nothing', async ($, on) => {
  const calls = seed($, on)
  await $.turn.complete({ answer: 'done', reason: 'answer', durationMs: 1, isAborted: false, turnId: 't1', agentId: 'a1' } as any)
  await settle()
  expect(calls.length).toBe(0)
})

test('a person prompt.submit posts the user route and passes through', async ($, on) => {
  const calls = seed($, on)
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  const r = await $.prompt.submit(submit({ kind: 'composer' }) as any)
  await settle()
  expect((r as any).text).toBe('hello')
  expect(calls.length).toBe(1)
  expect(calls[0]!.url).toBe('http://127.0.0.1:4517/api/mirror/user')
})

test('a plugin-origin prompt.submit is not posted but still passes through', async ($, on) => {
  const calls = seed($, on)
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  const r = await $.prompt.submit(submit({ kind: 'plugin', name: 'vibe-web' }) as any)
  await settle()
  expect((r as any).text).toBe('hello')
  expect(calls.length).toBe(0)
})

test('a rejected post does not throw out of the hook', async ($, on) => {
  const calls = seed($, on, { fail: true })
  await $.turn.complete({ answer: 'done', reason: 'answer', durationMs: 1, isAborted: false, turnId: 't1' } as any)
  await settle()
  expect(calls.length).toBe(1)
})

test('absent discovery posts nothing and does not throw', async ($, on) => {
  const calls = seed($, on, { discovery: null })
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  await $.turn.complete({ answer: 'done', reason: 'answer', durationMs: 1, isAborted: false, turnId: 't1' } as any)
  await $.prompt.submit(submit({ kind: 'composer' }) as any)
  await settle()
  expect(calls.length).toBe(0)
})

test('a non-2xx response is swallowed', async ($, on) => {
  const calls = seed($, on, { status: 500 })
  await $.turn.complete({ answer: 'done', reason: 'answer', durationMs: 1, isAborted: false, turnId: 't1' } as any)
  await settle()
  expect(calls.length).toBe(1)
})

test('a blank turn.complete answer posts nothing', async ($, on) => {
  const calls = seed($, on)
  await $.turn.complete({ answer: '  ', reason: 'answer', durationMs: 1, isAborted: false, turnId: 't1' } as any)
  await settle()
  expect(calls.length).toBe(0)
})

test('with no bound project nothing is posted, yet the submit still passes through', async ($, on) => {
  const calls = seed($, on, { bound: false })
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  await $.turn.complete({ answer: 'done', reason: 'answer', durationMs: 1, isAborted: false, turnId: 't1' } as any)
  const r = await $.prompt.submit(submit({ kind: 'composer' }) as any)
  await settle()
  expect((r as any).text).toBe('hello')
  expect(calls.length).toBe(0)
})
