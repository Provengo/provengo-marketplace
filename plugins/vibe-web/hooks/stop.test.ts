import { test } from 'claude-code/testing'
import { parseStopArgs, stopMessage } from './stop'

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

test('stopMessage for --all', () => {
  eq(stopMessage({ all: true, exitCode: 0, count: 3 }), 'Shut down 3 Vibe-testing engine(s).')
  eq(stopMessage({ all: true, exitCode: 0, count: 0 }), 'No Vibe-testing backend is running.')
})
