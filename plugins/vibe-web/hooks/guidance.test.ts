import { test } from 'claude-code/testing'
import { withGuidance } from './register'

const eq = (a: unknown, b: unknown) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`)
}

test('withGuidance puts the guidance first, then the request', () => {
  const out = withGuidance('GUIDE', 'scan my site')
  eq(out, "GUIDE\n\n----- The person's request -----\nscan my site")
  if (out.indexOf('GUIDE') > out.indexOf('scan my site')) throw new Error('guidance must come before the request')
})

test('withGuidance returns the request unchanged without usable guidance', () => {
  eq(withGuidance(undefined, 'scan my site'), 'scan my site')
  eq(withGuidance('', 'scan my site'), 'scan my site')
  eq(withGuidance('  \n\t ', 'scan my site'), 'scan my site')
})
