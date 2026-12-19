import { expect, test } from 'claude-code/testing'

test('session.start registers the command and passes the event through', async ($, on) => {
  let registered = ''
  on('command.register', (_, e) => {
    registered = (e as { name: string }).name
    return { value: { command: registered } }
  })
  // The stand-in returns a sentinel: it must survive the pass-through.
  on('session.start', (_, e) => ({ cwd: e.cwd, sentinel: 'kept' }) as never)

  const result = await $.session.start({
    cwd: '/',
    surface: 'desktop',
    isInteractive: true,
  })

  expect(registered).toBe('pvg-vibe-web')
  expect((result as { sentinel?: string }).sentinel).toBe('kept')
})
