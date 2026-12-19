import { expect, test } from 'claude-code/testing'

test('session.start passes the event through and registers nothing', async ($, on) => {
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  const result = await $.session.start({
    cwd: '/',
    surface: 'desktop',
    isInteractive: true,
  })

  expect(result.cwd).toBe('/')
})
