import { test } from 'claude-code/testing'
import { probeTerms, startTermsPoll } from './terms'

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

const reply = (ok: boolean, status: number, text: string) => async () => ({ ok, status, text })

test('probeTerms is false only for a 200 reporting accepted:false', async () => {
  let asked = ''
  const f = async (url: string) => {
    asked = url
    return { ok: true, status: 200, text: '{"accepted":false,"version":"1"}' }
  }
  if ((await probeTerms(f, 'http://127.0.0.1:4517')) !== false) throw new Error('expected false')
  if (asked !== 'http://127.0.0.1:4517/api/terms') throw new Error('wrong url ' + asked)
})

test('probeTerms fails open in every other case', async () => {
  const cases: Array<[string, () => Promise<{ ok: boolean; status: number; text: string }>]> = [
    ['accepted true', reply(true, 200, '{"accepted":true}')],
    ['501', reply(false, 501, '{"accepted":false}')],
    ['500', reply(false, 500, '{"accepted":false}')],
    ['rejected', async () => Promise.reject(new Error('down'))],
    ['garbage', reply(true, 200, 'not json')],
    ['no field', reply(true, 200, '{}')],
  ]
  for (const [name, f] of cases) {
    if ((await probeTerms(f, 'http://x')) !== true) throw new Error('not fail-open: ' + name)
  }
})

test('startTermsPoll reports each probe on the timer and stops cleanly', async () => {
  const timers = new Map<number, () => void>()
  let next = 1
  const results: boolean[] = []
  const outcomes = [false, false, true]
  const poll = startTermsPoll({
    probe: async () => outcomes.shift() ?? true,
    onResult: a => void results.push(a),
    intervalMs: 3000,
    setTimeout: (fn, ms) => {
      if (ms !== 3000) throw new Error('bad interval ' + ms)
      const id = next++
      timers.set(id, fn)
      return id
    },
    clearTimeout: id => void timers.delete(id as number),
  })
  const fire = async () => {
    const [id, fn] = [...timers.entries()][0]!
    timers.delete(id)
    fn()
    await flush()
  }
  await fire()
  await fire()
  if (results.join() !== 'false,false') throw new Error('got ' + results.join())
  poll.stop()
  if (timers.size !== 0) throw new Error('timer left pending')
  if (results.length !== 2) throw new Error('late result')
})

test('a probe that resolves after stop() is not reported', async () => {
  const timers: Array<() => void> = []
  let release: (v: boolean) => void = () => undefined
  const results: boolean[] = []
  const poll = startTermsPoll({
    probe: () => new Promise<boolean>(r => (release = r)),
    onResult: a => void results.push(a),
    intervalMs: 10,
    setTimeout: fn => timers.push(fn),
    clearTimeout: () => undefined,
  })
  timers[0]!()
  poll.stop()
  release(false)
  await flush()
  if (results.length !== 0) throw new Error('reported after stop')
  if (timers.length !== 1) throw new Error('rescheduled after stop')
})
