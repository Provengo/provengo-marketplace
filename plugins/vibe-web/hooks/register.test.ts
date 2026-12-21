import { expect, test } from 'claude-code/testing'
import { briefOnFirstState, pendingSection } from './register'
import type { PaneNeed } from './paneState'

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
