import { expect, test } from 'claude-code/testing'
import { revive } from './revive'
import type { ReviveDeps } from './revive'

// An engine that is gone; each field can be overridden, and everything shown and tried is recorded.
function world(over: Partial<ReviveDeps> = {}) {
  const shown: (string | undefined)[] = []
  let tries = 0
  const deps: ReviveDeps = {
    current: () => true,
    stopped: () => false,
    engineGone: async () => true,
    restarting: async () => false,
    crashed: async () => true,
    busy: () => false,
    reconnect: async () => { tries++ },
    show: async link => { if (shown[shown.length - 1] !== link || shown.length === 0) shown.push(link) },
    sleep: async () => {},
    ...over,
  }
  return { deps, shown, tries: () => tries }
}

test('revive: an engine that died is started again, and the pane says so', async () => {
  let up = false
  const w = world({ engineGone: async () => !up, reconnect: async () => { up = true } })
  await revive(w.deps)
  expect(w.shown).toEqual(['reconnecting', undefined])
})

test('revive: an engine that was shut down on purpose stays down', async () => {
  const w = world({ crashed: async () => false })
  await revive(w.deps)
  expect(w.shown).toEqual(['stopped'])
  expect(w.tries()).toBe(0)
  const byCommand = world({ stopped: () => true })
  await revive(byCommand.deps)
  expect(byCommand.shown).toEqual(['stopped'])
  expect(byCommand.tries()).toBe(0)
})

test('revive: during an update restart it only waits, however long it takes', async () => {
  let looks = 0
  const w = world({ restarting: async () => ++looks < 40, crashed: async () => false, engineGone: async () => looks < 40 })
  await revive(w.deps)
  expect(w.shown).toEqual(['reconnecting', undefined])
  expect(w.tries()).toBe(0)
})

test('revive: gives up after three tries and says so', async () => {
  const w = world()
  await revive(w.deps)
  expect(w.tries()).toBe(3)
  expect(w.shown).toEqual(['reconnecting', 'failed'])
})

test('revive: a start that is still going on (installing an update) does not use up the tries', async () => {
  let looks = 0
  const w = world({ busy: () => looks < 20, engineGone: async () => ++looks < 21 })
  await revive(w.deps)
  expect(w.shown).toEqual(['reconnecting', undefined])
})

test('revive: does nothing once another link took over', async () => {
  const w = world({ current: () => false })
  await revive(w.deps)
  expect(w.shown).toEqual([])
  expect(w.tries()).toBe(0)
})
