import { expect, test } from 'claude-code/testing'
import { probeAttach, startStalePoll } from './stale'

const ok = (body: unknown) => async () => ({ ok: true, status: 200, text: JSON.stringify(body) })

test('probeAttach: returns sessionVersion from the snapshot', async () => {
  expect(await probeAttach(ok({ sessionVersion: '0.4.0' }), 'http://x', 't')).toBe('0.4.0')
})

test('probeAttach: undefined on non-2xx, bad body, throw, or missing field', async () => {
  expect(await probeAttach(async () => ({ ok: false, status: 500, text: '' }), 'http://x', 't')).toBeUndefined()
  expect(await probeAttach(async () => ({ ok: true, status: 200, text: 'nope' }), 'http://x', 't')).toBeUndefined()
  expect(await probeAttach(async () => { throw new Error('x') }, 'http://x', 't')).toBeUndefined()
  expect(await probeAttach(ok({}), 'http://x', 't')).toBeUndefined()
})

test('startStalePoll: reports staleness each tick and stops', async () => {
  let fire: (() => void) | undefined
  const seen: boolean[] = []
  const poll = startStalePoll({
    check: async () => true,
    onResult: s => seen.push(s),
    intervalMs: 10,
    setTimeout: fn => { fire = fn; return 1 },
    clearTimeout: () => { fire = undefined },
  })
  fire!()
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  expect(seen).toEqual([true])
  poll.stop()
  expect(fire).toBeUndefined()
})

test('startStalePoll: an unknown result does not retract a shown banner', async () => {
  let fire: (() => void) | undefined
  const results: Array<boolean | undefined> = [true, undefined]
  const seen: boolean[] = []
  startStalePoll({
    check: async () => results.shift(),
    onResult: s => seen.push(s),
    intervalMs: 10,
    setTimeout: fn => { fire = fn; return 1 },
    clearTimeout: () => {},
  })
  for (let i = 0; i < 2; i++) {
    fire!()
    for (let j = 0; j < 5; j++) await Promise.resolve()
  }
  expect(seen).toEqual([true])
})
