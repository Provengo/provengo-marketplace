import { expect, test } from 'claude-code/testing'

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
