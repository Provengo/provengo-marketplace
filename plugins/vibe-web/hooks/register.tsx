import type { Register } from 'claude-code'

import { executeLaunch, planLaunch } from './launcher'
import { engineReadiness } from './lib'

// Placeholder minimum; release (6d) pins the real version that ships session binding.
const MIN_ENGINE = '0.3.4'

const GUIDANCE = { plugin: 'vibe-web', key: 'guidance' } as const
const SECTION_ID = 'vibe-web:assistant'

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'pvg-vibe-web',
      description: 'Open Vibe-testing and let this session drive it',
    })
    return next(e)
  })

  on('command.run', { command: 'pvg-vibe-web' }, async $ => {
    const env = await $.process.hookEnv()
    const cwd = env.CLAUDE_PROJECT_DIR ?? ''

    let installedVersion: string | undefined
    try {
      const v = await $.process.run(['vibe-engine', '--version'], { env })
      installedVersion =
        v.exitCode === 0 ? /\d+\.\d+\.\d+/.exec(v.stdout)?.[0] : undefined
    } catch {
      installedVersion = undefined
    }

    const plan = planLaunch({
      cwd,
      sessionId: env.CLAUDE_CODE_SESSION_ID,
      engine: engineReadiness({ installedVersion }, MIN_ENGINE),
    })
    if (plan.kind !== 'launch') return { text: plan.text }
    if (plan.projectDir === '') {
      return { text: 'Could not tell which project folder this is. Restart Claude Code in the project and run /pvg-vibe-web again.' }
    }

    const platform =
      (globalThis as { process?: { platform?: string } }).process?.platform ??
      (/^[A-Za-z]:[\\/]/.test(plan.projectDir) ? 'win32' : 'linux')

    const text = await executeLaunch(
      {
        run: (argv, runEnv) => $.process.run(argv, runEnv ? { env: runEnv } : undefined),
        readFile: p => $.fs.read(p) as Promise<string>,
        fetchGuidance: async (url, token) => {
          const r = await $.http.fetch(url, { headers: { Authorization: `Bearer ${token}` } })
          return { ok: r.ok, status: r.status, text: r.text }
        },
        storeGuidance: async g => {
          await $.state.set(GUIDANCE, g)
        },
      },
      { projectDir: plan.projectDir, sessionId: env.CLAUDE_CODE_SESSION_ID as string, platform, env },
    )
    return { text }
  })

  on('prompt.compose', async ($, e, next) => {
    const out = await next(e)
    const { value } = await $.state.get(GUIDANCE)
    if (typeof value !== 'string' || value.trim() === '') return out
    return {
      sections: [
        ...out.sections,
        { id: SECTION_ID, text: value, scope: 'session' as const },
      ],
    }
  })
}
