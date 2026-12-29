import { expect, test } from 'claude-code/testing'
import { BRIEF_INSTRUCTION, executeLaunch, parseCommandArgs, planLaunch, shouldBrief, submitRequest, INSTALL_TIMEOUT_MS, replaceOldEngine } from './launcher'

const ready = { ready: true }

// The folder inputs default to an empty folder with no directive, so older cases stay as they were.
const plan = (
  i: Omit<Parameters<typeof planLaunch>[0], 'cwdState' | 'directive' | 'instruction'> &
    Partial<Pick<Parameters<typeof planLaunch>[0], 'cwdState' | 'directive' | 'instruction'>>,
) => planLaunch({ cwdState: 'empty', directive: null, instruction: '', ...i })

test('parseCommandArgs: here, subfolder, plain, rejected', () => {
  expect(parseCommandArgs('here scan localhost')).toEqual({ directive: { kind: 'here' }, instruction: 'scan localhost' })
  expect(parseCommandArgs('HERE do x')).toEqual({ directive: { kind: 'here' }, instruction: 'do x' })
  expect(parseCommandArgs('./shop check login')).toEqual({
    directive: { kind: 'subfolder', name: 'shop' },
    instruction: 'check login',
  })
  expect(parseCommandArgs('.\\shop x')).toEqual({ directive: { kind: 'subfolder', name: 'shop' }, instruction: 'x' })
  expect(parseCommandArgs('scan localhost:8080')).toEqual({ directive: null, instruction: 'scan localhost:8080' })
  expect(parseCommandArgs('')).toEqual({ directive: null, instruction: '' })
  expect(parseCommandArgs('./../evil x')).toEqual({ directive: null, instruction: './../evil x' })
  expect(parseCommandArgs('./a/b x').directive).toBeNull()
})

test('plan: empty folder launches in cwd and passes the instruction', () => {
  const p = plan({ cwd: '/p', sessionId: 's1', engine: ready, instruction: 'scan it' })
  expect(p).toEqual({ kind: 'launch', projectDir: '/p', instruction: 'scan it' })
})

test('plan: an existing project is reused', () => {
  const p = plan({ cwd: '/p', sessionId: 's1', engine: ready, cwdState: 'project' })
  expect(p).toEqual({ kind: 'launch', projectDir: '/p', instruction: '' })
})

test('plan: a non-empty folder with no directive asks', () => {
  const p = plan({ cwd: '/p', sessionId: 's1', engine: ready, cwdState: 'nonempty' })
  expect(p.kind).toBe('ask-folder')
  if (p.kind === 'ask-folder') {
    expect(p.text).toContain('here')
    expect(p.text).toContain('./')
  }
})

test('plan: here overrides a non-empty folder', () => {
  const p = plan({ cwd: '/p', sessionId: 's1', engine: ready, cwdState: 'nonempty', directive: { kind: 'here' }, instruction: 'x' })
  expect(p).toEqual({ kind: 'launch', projectDir: '/p', instruction: 'x' })
})

test('plan: a subfolder directive launches in cwd/name', () => {
  const p = plan({
    cwd: '/p', sessionId: 's1', engine: ready, cwdState: 'nonempty',
    directive: { kind: 'subfolder', name: 'shop' },
  })
  expect(p).toEqual({ kind: 'launch', projectDir: '/p/shop', instruction: '' })
})

test('plan: not-ready and no-session win over the folder question', () => {
  expect(plan({ cwd: '/p', sessionId: 's1', engine: { ready: false }, cwdState: 'nonempty' }).kind).toBe('guide-install')
  expect(plan({ cwd: '/p', engine: ready, cwdState: 'nonempty' }).kind).toBe('no-session')
})

test('engine not ready guides the install', () => {
  const p = plan({
    cwd: '/p',
    sessionId: 's1',
    engine: { ready: false, guidance: 'Install it with: npm install -g @achiyae/vibe-testing' },
  })
  expect(p.kind).toBe('guide-install')
  if (p.kind === 'guide-install') expect(p.text).toContain('npm install -g @achiyae/vibe-testing')
})

test('engine not ready without guidance still names the install command', () => {
  const p = plan({ cwd: '/p', sessionId: 's1', engine: { ready: false } })
  expect(p.kind).toBe('guide-install')
  if (p.kind === 'guide-install') expect(p.text).toContain('npm install -g @achiyae/vibe-testing')
})

test('not ready wins over a missing session', () => {
  expect(plan({ cwd: '/p', engine: { ready: false } }).kind).toBe('guide-install')
})

test('missing session id gives a plain restart note', () => {
  for (const sessionId of [undefined, '']) {
    const p = plan({ cwd: '/p', sessionId, engine: ready })
    expect(p.kind).toBe('no-session')
    if (p.kind === 'no-session') expect(p.text).toContain('Restart Claude Code')
  }
})

test('ready with a session launches in the cwd', () => {
  const p = plan({ cwd: '/p', sessionId: 's1', engine: ready })
  expect(p.kind).toBe('launch')
  if (p.kind === 'launch') expect(p.projectDir).toBe('/p')
})

function seams(
  over: { update?: { updatable: boolean; latest: string | null } | null; install?: boolean; checkThrows?: boolean; decideThrows?: boolean; guidance?: 'ok' | 'fail' | 'throw'; bindCode?: number; reject?: 'start' | 'bind' | 'clear' | '/c' } = {},
) {
  const calls: string[] = []
  const argvs: string[][] = []
  const stored: string[] = []
  const decided: string[] = []
  return {
    decided,
    calls,
    argvs,
    stored,
    s: {
      checkUpdate: async () => {
        if (over.checkThrows) throw new Error('check boom')
        return over.update === undefined ? null : over.update
      },
      decideUpdate: async (latest: string) => {
        decided.push(latest)
        if (over.decideThrows) throw new Error('decide boom')
        return over.install ?? true
      },
      run: async (argv: readonly string[]) => {
        argvs.push([...argv])
        // label by the engine verb; strip the cmd /c wrapper only when it fronts provengo-vibe
        const eng = argv[0] === 'cmd' && argv[2] === 'provengo-vibe' ? argv.slice(2) : argv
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
    'cmd', '/c', 'provengo-vibe', 'start', '--detach', '--no-open', '--idle', '1500000', '--project', '/p',
  ])
  expect(x.argvs[1]).toEqual(['cmd', '/c', 'provengo-vibe', 'bind', '--session', 's1', '--project', '/p'])
})

test('the engine start passes --idle 1500000 so an abandoned plugin engine reaps', async () => {
  const x = seams()
  await executeLaunch(x.s, { ...args, platform: 'linux' })
  const start = x.argvs[0] as string[]
  for (const t of ['start', '--detach', '--no-open', '--project', '/p']) expect(start).toContain(t)
  expect(start[start.indexOf('--idle') + 1]).toBe('1500000')
})

test('off win32 the engine argv is not wrapped', async () => {
  const x = seams()
  await executeLaunch(x.s, { ...args, platform: 'linux' })
  expect(x.argvs[0]?.[0]).toBe('provengo-vibe')
  expect(x.argvs[1]?.[0]).toBe('provengo-vibe')
})

test('a start that rejects gives the plain could-not-start message, not a throw', async () => {
  const x = seams({ reject: 'start' })
  const text = await executeLaunch(x.s, args)
  expect(text).toContain('Vibe-testing could not start')
  expect(x.calls).toEqual(['store', 'provengo-vibe start'])
})

test('a bind that rejects gives the plain could-not-connect message, not a throw', async () => {
  const x = seams({ reject: 'bind' })
  const text = await executeLaunch(x.s, args)
  expect(text).toContain('could not be connected')
  expect(x.calls).toEqual(['store', 'provengo-vibe start', 'read', 'provengo-vibe bind'])
})

test('a failing guidance clear does not abort the launch', async () => {
  const x = seams({ reject: 'clear' })
  const text = await executeLaunch(x.s, args)
  expect(text).toContain('Vibe-testing is running')
  expect(x.calls[0]).toBe('provengo-vibe start')
})

test('launch order: clear, start, read, bind, fetch, store, open', async () => {
  const x = seams()
  const text = await executeLaunch(x.s, args)
  expect(x.calls).toEqual([
    'store',
    'provengo-vibe start',
    'read',
    'provengo-vibe bind',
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

test('the output names the page URL when the page opened', async () => {
  const x = seams()
  const text = await executeLaunch(x.s, args)
  expect(text).toContain('The Vibe-testing page is open at http://127.0.0.1:4517')
})

test('the output names the page URL when the page could not be opened', async () => {
  const x = seams({ reject: '/c' })
  const text = await executeLaunch(x.s, args)
  expect(text).toContain('Open the Vibe-testing page at http://127.0.0.1:4517')
})

test('a failed bind stops before guidance and opening', async () => {
  const x = seams({ bindCode: 1 })
  await executeLaunch(x.s, args)
  expect(x.calls).toEqual(['store', 'provengo-vibe start', 'read', 'provengo-vibe bind'])
})

test('startAndBind: starts and binds but never opens the browser, and returns the connection', async () => {
  const x = seams()
  const r = await startAndBind(x.s, args)
  expect(r.found).toEqual({ port: 4517, token: 't' })
  expect(r.guidanceNote).toBe('')
  // start -> read -> bind -> fetch -> store, with the clear first; crucially no 'cmd /c' open.
  expect(x.calls).toEqual(['store', 'provengo-vibe start', 'read', 'provengo-vibe bind', 'fetch', 'store'])
  expect(x.calls).not.toContain('cmd /c')
})

test('startAndBind: a start failure returns found null with the could-not-start error', async () => {
  const x = seams({ reject: 'start' })
  const r = await startAndBind(x.s, args)
  expect(r.found).toBeNull()
  expect(r.error).toContain('Vibe-testing could not start')
  expect(x.calls).toEqual(['store', 'provengo-vibe start'])
})

test('startAndBind: a guidance failure still binds, with a note and no throw', async () => {
  const x = seams({ guidance: 'fail' })
  const r = await startAndBind(x.s, args)
  expect(r.found).toEqual({ port: 4517, token: 't' })
  expect(r.guidanceNote).toContain('could not be loaded')
})

test('reconnectPlan: no project means do nothing', () => {
  expect(reconnectPlan({ hasProject: false, hasDiscovery: false, engineLive: false })).toBe('none')
  expect(reconnectPlan({ hasProject: false, hasDiscovery: true, engineLive: true })).toBe('none')
})

test('reconnectPlan: a project with a live engine rebinds', () => {
  expect(reconnectPlan({ hasProject: true, hasDiscovery: true, engineLive: true })).toBe('rebind')
})

test('reconnectPlan: a project whose engine is stopped autoloads (start it)', () => {
  // No discovery file at all (clean shutdown removed it).
  expect(reconnectPlan({ hasProject: true, hasDiscovery: false, engineLive: false })).toBe('autoload')
  // Stale discovery but the engine is not answering.
  expect(reconnectPlan({ hasProject: true, hasDiscovery: true, engineLive: false })).toBe('autoload')
})

test('reconnectPlan: no live engine but an unexpired restarting marker waits, never autoloads', () => {
  expect(reconnectPlan({ hasProject: true, hasDiscovery: false, engineLive: false, restarting: true })).toBe('wait')
  expect(reconnectPlan({ hasProject: true, hasDiscovery: true, engineLive: false, restarting: true })).toBe('wait')
})

test('reconnectPlan: an absent or expired marker keeps the current autoload behavior', () => {
  expect(reconnectPlan({ hasProject: true, hasDiscovery: false, engineLive: false, restarting: false })).toBe('autoload')
  expect(reconnectPlan({ hasProject: true, hasDiscovery: false, engineLive: false })).toBe('autoload')
})

test('reconnectPlan: a live engine rebinds even while a marker is present', () => {
  expect(reconnectPlan({ hasProject: true, hasDiscovery: true, engineLive: true, restarting: true })).toBe('rebind')
})

import { npmLsArgv, readinessFromProbe, reconnectPlan, startAndBind } from './launcher'

test('no-project: empty project folder gives a plain note', () => {
  const p = plan({ cwd: '', sessionId: 's1', engine: ready })
  expect(p.kind).toBe('no-project')
  if (p.kind === 'no-project') expect(p.text).toContain('project folder')
})

const lsOk = JSON.stringify({ dependencies: { '@achiyae/vibe-testing': { version: '0.4.0' } } })

test('probe: a current version is ready, so a launch proceeds', () => {
  const r = readinessFromProbe({ kind: 'checked', lsOutput: lsOk }, '0.4.0')
  expect(r.ready).toBe(true)
  expect(plan({ cwd: '/p', sessionId: 's1', engine: r }).kind).toBe('launch')
})

test('probe: an installed version below the floor is too old, so no launch', () => {
  const old = JSON.stringify({ dependencies: { '@achiyae/vibe-testing': { version: '0.3.4' } } })
  const r = readinessFromProbe({ kind: 'checked', lsOutput: old }, '0.4.0')
  expect(r.ready).toBe(false)
  expect(plan({ cwd: '/p', sessionId: 's1', engine: r }).kind).not.toBe('launch')
})

test('probe: absent package (npm exits non-zero but prints json) guides the install', () => {
  const r = readinessFromProbe({ kind: 'checked', lsOutput: '{}' }, '0.4.0')
  expect(r.ready).toBe(false)
  expect(r.guidance).toContain('npm install -g @achiyae/vibe-testing')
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

import { ensureEngineReady, npmInstallArgv } from './launcher'

const LS_OK = JSON.stringify({ dependencies: { '@achiyae/vibe-testing': { version: '0.4.0' } } })
const LS_MISSING = JSON.stringify({ dependencies: {} })

// A fake command runner that answers `npm ls` from a queue (last entry repeats) and `npm install` with a code.
function fakeRun(opts: { ls: string[]; install?: { exitCode: number } | 'throw'; lsThrows?: boolean }) {
  const calls: string[][] = []
  let lsCall = 0
  const run = async (argv: readonly string[]) => {
    calls.push([...argv])
    const joined = argv.join(' ')
    if (joined.includes(' install ')) {
      if (opts.install === 'throw') throw new Error('spawn failed')
      return { exitCode: opts.install?.exitCode ?? 0, stdout: '', stderr: '' }
    }
    if (opts.lsThrows) throw new Error('npm not found')
    const out = opts.ls[Math.min(lsCall, opts.ls.length - 1)] ?? '{}'
    lsCall++
    return { exitCode: 0, stdout: out, stderr: '' }
  }
  const installed = () => calls.some((c) => c.join(' ').includes(' install '))
  return { run, calls, installed }
}

test('npmInstallArgv installs the latest engine globally, through cmd on Windows', () => {
  expect(npmInstallArgv('linux')).toEqual(['npm', 'install', '-g', '@achiyae/vibe-testing@latest'])
  expect(npmInstallArgv('win32').slice(0, 3)).toEqual(['cmd', '/c', 'npm'])
})

test('ensureEngineReady: an engine that already meets the floor is left alone (no install)', async () => {
  const f = fakeRun({ ls: [LS_OK] })
  const r = await ensureEngineReady(f.run, { platform: 'linux', env: {}, min: '0.4.0' })
  expect(r.readiness.ready).toBe(true)
  expect(r.note).toBe('')
  expect(f.installed()).toBe(false)
})

test('ensureEngineReady: a missing engine is installed, then reads as ready', async () => {
  const f = fakeRun({ ls: [LS_MISSING, LS_OK], install: { exitCode: 0 } })
  const r = await ensureEngineReady(f.run, { platform: 'linux', env: {}, min: '0.4.0' })
  expect(f.installed()).toBe(true)
  expect(r.readiness.ready).toBe(true)
  expect(r.note).toContain('Installed')
})

test('ensureEngineReady: a failed install leaves it not ready with no note', async () => {
  const f = fakeRun({ ls: [LS_MISSING], install: { exitCode: 1 } })
  const r = await ensureEngineReady(f.run, { platform: 'linux', env: {}, min: '0.4.0' })
  expect(f.installed()).toBe(true)
  expect(r.readiness.ready).toBe(false)
  expect(r.note).toBe('')
})

// The engine used to be @provengo/vibe-testing. Both packages own the provengo-vibe command, so npm refuses a plain install over it.
function fakeOldPackage(opts: { old: boolean }) {
  const calls: string[] = []
  let installed = false
  const run = async (argv: readonly string[]) => {
    const line = argv.join(' ')
    calls.push(line)
    if (line.includes(' install ')) {
      installed = line.includes('--force')
      return { exitCode: installed ? 0 : 1, stdout: '', stderr: 'EEXIST' }
    }
    if (line.includes('@provengo/vibe-testing')) {
      const deps = opts.old ? { '@provengo/vibe-testing': { version: '0.5.4' } } : {}
      return { exitCode: 0, stdout: JSON.stringify({ dependencies: deps }), stderr: '' }
    }
    return { exitCode: 0, stdout: installed ? LS_OK : LS_MISSING, stderr: '' }
  }
  return { run, calls }
}

test('ensureEngineReady: the engine under its old package name is replaced, and never uninstalled', async () => {
  const f = fakeOldPackage({ old: true })
  const r = await ensureEngineReady(f.run, { platform: 'linux', env: {}, min: '0.4.0' })
  expect(r.readiness.ready).toBe(true)
  expect(f.calls.some((c) => c.includes('@achiyae/vibe-testing@latest --force'))).toBe(true)
  // Uninstalling the old package afterwards would take the shared command with it.
  expect(f.calls.some((c) => c.includes('uninstall'))).toBe(false)
})

test('ensureEngineReady: without the old package a failed install is never forced', async () => {
  const f = fakeOldPackage({ old: false })
  const r = await ensureEngineReady(f.run, { platform: 'linux', env: {}, min: '0.4.0' })
  expect(r.readiness.ready).toBe(false)
  expect(f.calls.some((c) => c.includes('--force'))).toBe(false)
})

test('installs get minutes, not the 30 seconds a command has by default', async () => {
  const limits: Record<string, number | undefined> = {}
  const f = fakeOldPackage({ old: true })
  const run = async (argv: readonly string[], _env?: Record<string, string>, timeoutMs?: number) => {
    if (argv.includes('install')) limits[argv.includes('--force') ? 'forced' : 'plain'] = timeoutMs
    return f.run(argv)
  }
  let told = 0
  await ensureEngineReady(run, { platform: 'linux', env: {}, min: '0.4.0', onInstall: () => void told++ })
  expect(limits).toEqual({ plain: INSTALL_TIMEOUT_MS, forced: INSTALL_TIMEOUT_MS })
  expect(INSTALL_TIMEOUT_MS).toBe(600_000)
  expect(told).toBe(1)
})

test('a start that may install an update gets minutes too', async () => {
  for (const [updatable, want] of [[true, INSTALL_TIMEOUT_MS], [false, 60_000]] as const) {
    let limit: number | undefined
    const seams = {
      ...mkSeams({}).seams,
      run: async (argv: readonly string[], _env?: Record<string, string>, timeoutMs?: number) => {
        if (argv.includes('start')) limit = timeoutMs
        return { exitCode: 0, stdout: '', stderr: '' }
      },
      checkUpdate: async () => ({ updatable, latest: '9.9.9' }),
    }
    await startAndBind(seams, { projectDir: '/p', sessionId: 's', platform: 'linux', env: {} })
    expect(limit).toBe(want)
  }
})

test('a failed install says what npm said', async () => {
  const run = async (argv: readonly string[]) =>
    argv.includes('install')
      ? { exitCode: 243, stdout: '', stderr: 'npm error code EACCES\nnpm error syscall mkdir\nnpm error path /usr/lib\nnpm error errno -13\nnpm error Error: EACCES: permission denied, mkdir /usr/lib' }
      : { exitCode: 0, stdout: LS_MISSING, stderr: '' }
  const r = await ensureEngineReady(run, { platform: 'linux', env: {}, min: '0.4.0' })
  expect(r.readiness.guidance).toContain('EACCES: permission denied')
  expect(r.readiness.guidance).toContain('npm install -g @achiyae/vibe-testing')
})

test('an install that was cut off says so', async () => {
  const f = fakeRun({ ls: [LS_MISSING], install: 'throw' })
  const r = await ensureEngineReady(f.run, { platform: 'linux', env: {}, min: '0.4.0' })
  expect(r.readiness.guidance).toContain('did not finish')
})

test('replaceOldEngine: an old engine is replaced after the countdown, or kept when cancelled', async () => {
  for (const yes of [true, false]) {
    const f = fakeOldPackage({ old: true })
    let asked = 0
    await replaceOldEngine({ run: f.run, decideUpdate: async () => (asked++, yes) }, { platform: 'linux', env: {}, min: '0.4.0' })
    expect(asked).toBe(1)
    expect(f.calls.some(c => c.includes('--force'))).toBe(yes)
  }
})

test('replaceOldEngine: a current engine, or none at all, is left alone without asking', async () => {
  for (const ls of [LS_OK, LS_MISSING]) {
    const f = fakeRun({ ls: [ls] })
    await replaceOldEngine({ run: f.run, decideUpdate: async () => { throw new Error('asked') } }, { platform: 'linux', env: {}, min: '0.4.0' })
    expect(f.installed()).toBe(false)
  }
})

test('ensureEngineReady: when npm itself cannot run, no install is attempted', async () => {
  const f = fakeRun({ ls: [], lsThrows: true })
  const r = await ensureEngineReady(f.run, { platform: 'linux', env: {}, min: '0.4.0' })
  expect(f.installed()).toBe(false)
  expect(r.readiness.ready).toBe(false)
  expect(r.note).toBe('')
})

test('a launch clears stale guidance first', async () => {
  const x = seams({ guidance: 'fail' })
  await executeLaunch(x.s, args)
  expect(x.calls[0]).toBe('store')
  expect(x.stored).toEqual([''])
})

test('submitRequest: submits the trimmed request once', () => {
  const calls: string[] = []
  submitRequest((t) => { calls.push(t); return Promise.resolve() }, '  scan it  ')
  expect(calls).toEqual(['scan it'])
})

test('submitRequest: empty or whitespace request submits nothing', () => {
  const calls: string[] = []
  const submit = (t: string) => { calls.push(t); return Promise.resolve() }
  submitRequest(submit, '')
  submitRequest(submit, '   \n ')
  expect(calls).toEqual([])
})

test('submitRequest: a rejected submit does not throw or leak', async () => {
  expect(() => submitRequest(() => Promise.reject(new Error('boom')), 'x')).not.toThrow()
  expect(() => submitRequest(() => { throw new Error('sync') }, 'x')).not.toThrow()
  await Promise.resolve()
  await Promise.resolve()
})
import { cwdStateOf } from './launcher'

test('cwdStateOf: a vibe.json makes it a project regardless of entries', () => {
  expect(cwdStateOf(true, ['x'])).toBe('project')
  expect(cwdStateOf(true, [])).toBe('project')
})

test('cwdStateOf: only the engine .vibe dir (or nothing) is empty', () => {
  expect(cwdStateOf(false, ['.vibe'])).toBe('empty')
  expect(cwdStateOf(false, [])).toBe('empty')
})

test('cwdStateOf: any entry besides .vibe is nonempty', () => {
  expect(cwdStateOf(false, ['.vibe', 'README.md'])).toBe('nonempty')
  expect(cwdStateOf(false, ['README.md'])).toBe('nonempty')
})

import { executeRebind, needsReconnect, shouldRebind } from './launcher'

test('shouldRebind: needs all four inputs', () => {
  const all = { cwd: '/p', sessionId: 's1', hasDiscovery: true, engineLive: true }
  expect(shouldRebind(all)).toBe(true)
  expect(shouldRebind({ ...all, cwd: '' })).toBe(false)
  expect(shouldRebind({ ...all, sessionId: undefined })).toBe(false)
  expect(shouldRebind({ ...all, sessionId: '' })).toBe(false)
  expect(shouldRebind({ ...all, hasDiscovery: false })).toBe(false)
  expect(shouldRebind({ ...all, engineLive: false })).toBe(false)
})

const rebindArgs = { projectDir: '/p', sessionId: 's1', platform: 'linux', env: { A: 'b' }, found: { port: 4517, token: 'tok' } }
const mkSeams = (o: { run?: () => Promise<{ exitCode: number; stdout: string; stderr: string }>; g?: () => Promise<{ ok: boolean; status: number; text: string }> }) => {
  const calls = { run: [] as unknown[], guid: [] as unknown[], stored: [] as string[] }
  const seams = {
    run: async (argv: readonly string[], env?: Record<string, string>) => {
      calls.run.push([argv, env])
      return o.run ? o.run() : { exitCode: 0, stdout: '', stderr: '' }
    },
    readFile: async () => '',
    fetchGuidance: async (url: string, token: string) => {
      calls.guid.push([url, token])
      return o.g ? o.g() : { ok: true, status: 200, text: 'RULES' }
    },
    storeGuidance: async (t: string) => { calls.stored.push(t) },
    checkUpdate: async () => null,
    decideUpdate: async () => true,
  }
  return { seams, calls }
}

test('executeRebind: binds, fetches guidance with token, stores it', async () => {
  const { seams, calls } = mkSeams({})
  await executeRebind(seams, rebindArgs)
  expect(calls.run).toEqual([[['provengo-vibe', 'bind', '--session', 's1', '--project', '/p'], { A: 'b' }]])
  expect(calls.guid).toEqual([['http://127.0.0.1:4517/api/session/guidance', 'tok']])
  expect(calls.stored).toEqual(['RULES'])
})

test('executeRebind: guidance not ok stores empty', async () => {
  const { seams, calls } = mkSeams({ g: async () => ({ ok: false, status: 404, text: '' }) })
  await executeRebind(seams, rebindArgs)
  expect(calls.stored).toEqual([''])
})

test('executeRebind: run throwing resolves and stores empty', async () => {
  const { seams, calls } = mkSeams({ run: async () => { throw new Error('boom') } })
  await executeRebind(seams, rebindArgs)
  expect(calls.stored).toEqual([''])
})

test('needsReconnect: only a non-empty session id not yet reconnected', () => {
  expect(needsReconnect(undefined, undefined)).toBe(false)
  expect(needsReconnect('', 'x')).toBe(false)
  expect(needsReconnect('a', undefined)).toBe(true)
  expect(needsReconnect('a', 'a')).toBe(false)
  expect(needsReconnect('a', 'b')).toBe(true)
})

test('needsReconnect: a lost binding re-fires within the same session id, never without an id', () => {
  expect(needsReconnect('a', 'a', true)).toBe(true)
  expect(needsReconnect('a', 'a', false)).toBe(false)
  expect(needsReconnect(undefined, 'a', true)).toBe(false)
  expect(needsReconnect('', 'a', true)).toBe(false)
})

test('shouldBrief: a scanned or suites stage is worth briefing', () => {
  expect(shouldBrief({ stage: 'scanned', needsYou: [] })).toBe(true)
  expect(shouldBrief({ stage: 'suites', needsYou: [] })).toBe(true)
})
test('shouldBrief: nothing scanned and nothing waiting is not', () => {
  expect(shouldBrief({ stage: 'before-scan', needsYou: [] })).toBe(false)
  expect(shouldBrief({ stage: 'scanning', needsYou: [] })).toBe(false)
  expect(shouldBrief({ stage: 'none', needsYou: [] })).toBe(false)
})
test('shouldBrief: a waiting item is worth briefing at any stage', () => {
  expect(shouldBrief({ stage: 'before-scan', needsYou: [{ id: 'a1' } as never] })).toBe(true)
})
test('BRIEF_INSTRUCTION reads as a short status ask', () => {
  expect(BRIEF_INSTRUCTION).toMatch(/status|briefing/i)
  expect(BRIEF_INSTRUCTION.length).toBeLessThan(300)
})

test('startAndBind: unknown update state passes neither flag and never asks', async () => {
  const x = seams({ update: null })
  await startAndBind(x.s, args)
  const start = x.argvs[0]
  expect(start).not.toContain('--no-self-update')
  expect(start).not.toContain('--update-no-prompt')
  expect(x.decided).toEqual([])
})

test('startAndBind: not updatable passes --no-self-update and never asks', async () => {
  const x = seams({ update: { updatable: false, latest: null } })
  await startAndBind(x.s, args)
  expect(x.argvs[0]).toContain('--no-self-update')
  expect(x.decided).toEqual([])
})

test('startAndBind: updatable + install passes --update-no-prompt', async () => {
  const x = seams({ update: { updatable: true, latest: '1.2.3' }, install: true })
  await startAndBind(x.s, args)
  expect(x.argvs[0]).toContain('--update-no-prompt')
  expect(x.argvs[0]).not.toContain('--no-self-update')
  expect(x.decided).toEqual(['1.2.3'])
})

test('startAndBind: updatable + cancel passes --no-self-update', async () => {
  const x = seams({ update: { updatable: true, latest: '1.2.3' }, install: false })
  await startAndBind(x.s, args)
  expect(x.argvs[0]).toContain('--no-self-update')
  expect(x.argvs[0]).not.toContain('--update-no-prompt')
  expect(x.decided).toEqual(['1.2.3'])
})
test('startAndBind: checkUpdate rejecting still starts, with --no-self-update', async () => {
  const x = seams({ checkThrows: true })
  await startAndBind(x.s, args)
  expect(x.argvs.length).toBeGreaterThan(0)
  expect(x.argvs[0]).toContain('--no-self-update')
  expect(x.argvs[0]).not.toContain('--update-no-prompt')
})

test('startAndBind: decideUpdate rejecting (updatable) still starts, with --no-self-update', async () => {
  const x = seams({ update: { updatable: true, latest: '1.2.3' }, decideThrows: true })
  await startAndBind(x.s, args)
  expect(x.argvs.length).toBeGreaterThan(0)
  expect(x.argvs[0]).toContain('--no-self-update')
  expect(x.argvs[0]).not.toContain('--update-no-prompt')
})
