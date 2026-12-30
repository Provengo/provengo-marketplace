import { test } from 'claude-code/testing'
import { parseStopArgs, parseStopCount, stopMessage, stoppedMessage, waitUntilDown } from './stop'

const eq = (a: unknown, b: unknown) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`)
}

test('parseStopArgs reads --all and --force in any order', () => {
  eq(parseStopArgs(''), { all: false, force: false })
  eq(parseStopArgs('--all'), { all: true, force: false })
  eq(parseStopArgs('--force'), { all: false, force: true })
  eq(parseStopArgs('--all --force'), { all: true, force: true })
  eq(parseStopArgs('  --force   --all '), { all: true, force: true })
})

test('waitUntilDown returns once every engine is down, and what is left when the time is up', async () => {
  const polls: Record<number, number> = { 1: 1, 2: 3 }
  let slept = 0
  const sleep = async (ms: number) => { slept += ms }
  eq(await waitUntilDown([1, 2], async p => polls[p]!-- > 0, sleep, 10_000), [])
  if (slept === 0 || slept >= 10_000) throw new Error(`slept ${slept}`)
  eq(await waitUntilDown([1, 2], async p => p === 2, sleep, 2_000), [2])
  eq(await waitUntilDown([], async () => true, sleep, 2_000), [])
})

test('stoppedMessage says it is over, or how many still answer', () => {
  eq(stoppedMessage({ all: true, total: 2, left: 0 }), 'All 2 Vibe-testing engines are down.')
  eq(stoppedMessage({ all: true, total: 1, left: 0 }), 'The Vibe-testing engine is down.')
  eq(stoppedMessage({ all: true, total: 0, left: 0 }), 'No Vibe-testing backend is running.')
  eq(stoppedMessage({ all: false, total: 1, left: 0, project: 'shop' }), 'The Vibe-testing engine for shop is down.')
  eq(stoppedMessage({ all: true, total: 2, left: 1 }), '1 of 2 Vibe-testing engines did not shut down in time. Run `/pvg-vibe-stop --all --force` to try again.')
  eq(stoppedMessage({ all: false, total: 1, left: 1, project: 'shop' }), 'The Vibe-testing engine for shop did not shut down in time. Run `/pvg-vibe-stop --force` to try again.')
})

test('stopMessage for a single project', () => {
  eq(stopMessage({ all: false, exitCode: 0, project: 'shop' }), 'Shut down the backend for shop.')
  eq(
    stopMessage({ all: false, exitCode: 2, project: 'shop' }),
    'shop has a test running; nothing was stopped. Re-run `/pvg-vibe-stop --force` to stop it anyway.',
  )
  eq(stopMessage({ all: false, exitCode: 0, project: 'shop', count: 0 }), 'No Vibe-testing backend is running.')
})

test('parseStopCount is 0 only when the output says nothing was running', () => {
  eq(parseStopCount('', true), undefined)
  eq(parseStopCount('  \n', false), undefined)
  eq(parseStopCount('No engines running.', true), 0)
  eq(parseStopCount('Stopped /a\nStopped /b', true), 2)
  eq(parseStopCount('Stopped /a\n/b: was not running', true), 1)
  eq(parseStopCount('/a: was not running\n/b: was not running', true), 0)
  eq(parseStopCount('Engine stopped', false), 1)
  eq(parseStopCount('Engine was not running', false), 0)
  eq(parseStopCount('something drifted', false), undefined)
  eq(parseStopCount('something drifted', true), undefined)
})

test('an unknown count on exit 0 still reports stopped', () => {
  eq(stopMessage({ all: false, exitCode: 0, project: 'shop', count: undefined }), 'Shut down the backend for shop.')
})

test('stopMessage for --all', () => {
  eq(stopMessage({ all: true, exitCode: 0, count: 3 }), 'Shut down 3 Vibe-testing engine(s).')
  eq(stopMessage({ all: true, exitCode: 0, count: 0 }), 'No Vibe-testing backend is running.')
  eq(
    stopMessage({ all: true, exitCode: 2 }),
    'A test is running on at least one engine; that one was not stopped. Re-run `/pvg-vibe-stop --all --force` to stop it anyway.',
  )
})
