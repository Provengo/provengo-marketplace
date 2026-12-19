import { expect, test } from 'claude-code/testing'
import { executeLaunch, planLaunch } from './launcher'

const ready = { ready: true }

test('engine not ready guides the install', () => {
  const p = planLaunch({
    cwd: '/p',
    sessionId: 's1',
    engine: { ready: false, guidance: 'Install it with: npm install -g @provengo/vibe-testing' },
  })
  expect(p.kind).toBe('guide-install')
  if (p.kind === 'guide-install') expect(p.text).toContain('npm install -g @provengo/vibe-testing')
})

test('engine not ready without guidance still names the install command', () => {
  const p = planLaunch({ cwd: '/p', sessionId: 's1', engine: { ready: false } })
  expect(p.kind).toBe('guide-install')
  if (p.kind === 'guide-install') expect(p.text).toContain('npm install -g @provengo/vibe-testing')
})

test('not ready wins over a missing session', () => {
  expect(planLaunch({ cwd: '/p', engine: { ready: false } }).kind).toBe('guide-install')
})

test('missing session id gives a plain restart note', () => {
  for (const sessionId of [undefined, '']) {
    const p = planLaunch({ cwd: '/p', sessionId, engine: ready })
    expect(p.kind).toBe('no-session')
    if (p.kind === 'no-session') expect(p.text).toContain('Restart Claude Code')
  }
})

test('ready with a session launches in the cwd', () => {
  const p = planLaunch({ cwd: '/p', sessionId: 's1', engine: ready })
  expect(p.kind).toBe('launch')
  if (p.kind === 'launch') expect(p.projectDir).toBe('/p')
})

function seams(over: { guidance?: 'ok' | 'fail' | 'throw'; bindCode?: number } = {}) {
  const calls: string[] = []
  const stored: string[] = []
  return {
    calls,
    stored,
    s: {
      run: async (argv: readonly string[]) => {
        calls.push(argv.slice(0, 2).join(' '))
        const code = argv[1] === 'bind' ? (over.bindCode ?? 0) : 0
        return { exitCode: code, stdout: '', stderr: '' }
      },
      readFile: async () => {
        calls.push('read')
        return JSON.stringify({ port: 4517, token: 't' })
      },
      fetchGuidance: async (url: string, token: string) => {
        calls.push('fetch')
        expect(url).toBe('http://127.0.0.1:4517/api/session/guidance')
        expect(token).toBe('t')
        if (over.guidance === 'throw') throw new Error('boom')
        if (over.guidance === 'fail') return { ok: false, status: 404, text: '' }
        return { ok: true, status: 200, text: 'GUIDE' }
      },
      storeGuidance: async (t: string) => {
        calls.push('store')
        stored.push(t)
      },
    },
  }
}
const args = { projectDir: '/p', sessionId: 's1', platform: 'win32', env: {} }

test('launch order: start, read, bind, fetch, store, open', async () => {
  const x = seams()
  const text = await executeLaunch(x.s, args)
  expect(x.calls).toEqual([
    'vibe-engine start',
    'read',
    'vibe-engine bind',
    'fetch',
    'store',
    'cmd /c',
  ])
  expect(x.stored).toEqual(['GUIDE'])
  expect(text).toContain('Vibe-testing is running')
})

test('a guidance failure does not abort: note plainly, still open the page', async () => {
  for (const g of ['fail', 'throw'] as const) {
    const x = seams({ guidance: g })
    const text = await executeLaunch(x.s, args)
    expect(x.calls[x.calls.length - 1]).toBe('cmd /c')
    expect(x.stored).toEqual([])
    expect(text).toContain('could not be loaded')
  }
})

test('a failed bind stops before guidance and opening', async () => {
  const x = seams({ bindCode: 1 })
  await executeLaunch(x.s, args)
  expect(x.calls).toEqual(['vibe-engine start', 'read', 'vibe-engine bind'])
})
