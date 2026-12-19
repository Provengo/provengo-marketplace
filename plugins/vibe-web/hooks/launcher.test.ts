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

function seams(
  over: { guidance?: 'ok' | 'fail' | 'throw'; bindCode?: number; reject?: 'start' | 'bind' | 'clear' } = {},
) {
  const calls: string[] = []
  const argvs: string[][] = []
  const stored: string[] = []
  return {
    calls,
    argvs,
    stored,
    s: {
      run: async (argv: readonly string[]) => {
        argvs.push([...argv])
        // label by the engine verb; strip the cmd /c wrapper only when it fronts vibe-engine
        const eng = argv[0] === 'cmd' && argv[2] === 'vibe-engine' ? argv.slice(2) : argv
        calls.push(eng.slice(0, 2).join(' '))
        if (over.reject && eng[1] === over.reject) throw new Error('spawn ENOENT')
        const code = eng[1] === 'bind' ? (over.bindCode ?? 0) : 0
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
        if (over.reject === 'clear' && t === '') throw new Error('state down')
        calls.push('store')
        stored.push(t)
      },
    },
  }
}
const args = { projectDir: '/p', sessionId: 's1', platform: 'win32', env: {} }

test('on win32 the engine start and bind run through cmd /c', async () => {
  const x = seams()
  await executeLaunch(x.s, args)
  expect(x.argvs[0]).toEqual([
    'cmd', '/c', 'vibe-engine', 'start', '--detach', '--no-open', '--project', '/p',
  ])
  expect(x.argvs[1]).toEqual(['cmd', '/c', 'vibe-engine', 'bind', '--session', 's1', '--project', '/p'])
})

test('off win32 the engine argv is not wrapped', async () => {
  const x = seams()
  await executeLaunch(x.s, { ...args, platform: 'linux' })
  expect(x.argvs[0]?.[0]).toBe('vibe-engine')
  expect(x.argvs[1]?.[0]).toBe('vibe-engine')
})

test('a start that rejects gives the plain could-not-start message, not a throw', async () => {
  const x = seams({ reject: 'start' })
  const text = await executeLaunch(x.s, args)
  expect(text).toContain('Vibe-testing could not start')
  expect(x.calls).toEqual(['store', 'vibe-engine start'])
})

test('a bind that rejects gives the plain could-not-connect message, not a throw', async () => {
  const x = seams({ reject: 'bind' })
  const text = await executeLaunch(x.s, args)
  expect(text).toContain('could not be connected')
  expect(x.calls).toEqual(['store', 'vibe-engine start', 'read', 'vibe-engine bind'])
})

test('a failing guidance clear does not abort the launch', async () => {
  const x = seams({ reject: 'clear' })
  const text = await executeLaunch(x.s, args)
  expect(text).toContain('Vibe-testing is running')
  expect(x.calls[0]).toBe('vibe-engine start')
})

test('launch order: clear, start, read, bind, fetch, store, open', async () => {
  const x = seams()
  const text = await executeLaunch(x.s, args)
  expect(x.calls).toEqual([
    'store',
    'vibe-engine start',
    'read',
    'vibe-engine bind',
    'fetch',
    'store',
    'cmd /c',
  ])
  expect(x.stored).toEqual(['', 'GUIDE'])
  expect(text).toContain('Vibe-testing is running')
})

test('a guidance failure does not abort: note plainly, still open the page', async () => {
  for (const g of ['fail', 'throw'] as const) {
    const x = seams({ guidance: g })
    const text = await executeLaunch(x.s, args)
    expect(x.calls[x.calls.length - 1]).toBe('cmd /c')
    expect(x.stored).toEqual([''])
    expect(text).toContain('could not be loaded')
  }
})

test('a failed bind stops before guidance and opening', async () => {
  const x = seams({ bindCode: 1 })
  await executeLaunch(x.s, args)
  expect(x.calls).toEqual(['store', 'vibe-engine start', 'read', 'vibe-engine bind'])
})

import { npmLsArgv, readinessFromProbe } from './launcher'

test('no-project: empty project folder gives a plain note', () => {
  const p = planLaunch({ cwd: '', sessionId: 's1', engine: ready })
  expect(p.kind).toBe('no-project')
  if (p.kind === 'no-project') expect(p.text).toContain('project folder')
})

const lsOk = JSON.stringify({ dependencies: { '@provengo/vibe-testing': { version: '0.4.0' } } })

test('probe: a current version is ready, so a launch proceeds', () => {
  const r = readinessFromProbe({ kind: 'checked', lsOutput: lsOk }, '0.4.0')
  expect(r.ready).toBe(true)
  expect(planLaunch({ cwd: '/p', sessionId: 's1', engine: r }).kind).toBe('launch')
})

test('probe: an installed version below the floor is too old, so no launch', () => {
  const old = JSON.stringify({ dependencies: { '@provengo/vibe-testing': { version: '0.3.4' } } })
  const r = readinessFromProbe({ kind: 'checked', lsOutput: old }, '0.4.0')
  expect(r.ready).toBe(false)
  expect(planLaunch({ cwd: '/p', sessionId: 's1', engine: r }).kind).not.toBe('launch')
})

test('probe: absent package (npm exits non-zero but prints json) guides the install', () => {
  const r = readinessFromProbe({ kind: 'checked', lsOutput: '{}' }, '0.4.0')
  expect(r.ready).toBe(false)
  expect(r.guidance).toContain('npm install -g @provengo/vibe-testing')
})

test('probe: failure says it could not check, not "not installed"', () => {
  for (const probe of [
    { kind: 'probe-failed' as const },
    { kind: 'checked' as const, lsOutput: 'garbage' },
  ]) {
    const r = readinessFromProbe(probe, '0.4.0')
    expect(r.ready).toBe(false)
    expect(r.guidance).toContain("Couldn't check")
    expect(r.guidance).not.toContain('not installed')
  }
})

test('npm is run through cmd on Windows', () => {
  expect(npmLsArgv('win32').slice(0, 3)).toEqual(['cmd', '/c', 'npm'])
  expect(npmLsArgv('linux')[0]).toBe('npm')
})

test('probe: an npm error json is a probe failure, not not-installed', () => {
  const r = readinessFromProbe(
    { kind: 'checked', lsOutput: JSON.stringify({ error: { code: 'ELSPROBLEMS', summary: 'x' } }) },
    '0.4.0',
  )
  expect(r.ready).toBe(false)
  expect(r.guidance).toContain("Couldn't check")
  expect(r.guidance).not.toContain('not installed')
})

test('a launch clears stale guidance first', async () => {
  const x = seams({ guidance: 'fail' })
  await executeLaunch(x.s, args)
  expect(x.calls[0]).toBe('store')
  expect(x.stored).toEqual([''])
})
