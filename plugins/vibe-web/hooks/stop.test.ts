import { test } from 'claude-code/testing'
import { parseStopArgs, parseStopCount, stopMessage } from './stop'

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
