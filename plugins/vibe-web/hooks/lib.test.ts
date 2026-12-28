import { expect, test } from 'claude-code/testing'
import {
  compareEngineVersion,
  engineReadiness,
  hostArgv,
  isEngineStale,
  osOpenArgv,
  pageUrl,
  parseDiscovery,
} from './lib'

test('compareEngineVersion: equal or newer is ok', async () => {
  expect(compareEngineVersion('1.2.3', '1.2.3')).toBe('ok')
  expect(compareEngineVersion('1.10.0', '1.9.9')).toBe('ok')
  expect(compareEngineVersion('2.0.0', '1.99.99')).toBe('ok')
})

test('compareEngineVersion: older is too-old', async () => {
  expect(compareEngineVersion('1.2.2', '1.2.3')).toBe('too-old')
  expect(compareEngineVersion('0.9.0', '1.0.0')).toBe('too-old')
})

test('compareEngineVersion: garbage is unparseable', async () => {
  expect(compareEngineVersion('abc', '1.0.0')).toBe('unparseable')
  expect(compareEngineVersion('', '1.0.0')).toBe('unparseable')
  expect(compareEngineVersion('1.0.0', 'x')).toBe('unparseable')
})

test('engineReadiness: missing engine is not ready and says how to install', async () => {
  const r = engineReadiness({}, '0.1.0')
  expect(r.ready).toBe(false)
  expect(r.guidance).toContain('npm install -g @provengo/vibe-testing')
})

test('engineReadiness: too-old engine is not ready', async () => {
  const r = engineReadiness({ installedVersion: '0.0.9' }, '0.1.0')
  expect(r.ready).toBe(false)
  expect(r.guidance).toContain('npm install -g @provengo/vibe-testing')
})

test('engineReadiness: unparseable version is not ready', async () => {
  const r = engineReadiness({ installedVersion: 'weird' }, '0.1.0')
  expect(r.ready).toBe(false)
  expect(typeof r.guidance).toBe('string')
})

test('engineReadiness: current engine is ready', async () => {
  const r = engineReadiness({ installedVersion: '0.1.0' }, '0.1.0')
  expect(r.ready).toBe(true)
  expect(r.guidance).toBeUndefined()
})

test('guidance never says model', async () => {
  for (const v of [undefined, '0.0.1', 'weird']) {
    const g = engineReadiness({ installedVersion: v }, '0.1.0').guidance ?? ''
    expect(/model/i.test(g)).toBe(false)
  }
})

test('pageUrl builds the local address', async () => {
  expect(pageUrl(4517)).toBe('http://127.0.0.1:4517')
})

test('osOpenArgv picks the opener per platform', async () => {
  const u = 'http://127.0.0.1:4517'
  expect(osOpenArgv(u, 'win32')).toEqual(['cmd', '/c', 'start', '', u])
  expect(osOpenArgv(u, 'darwin')).toEqual(['open', u])
  expect(osOpenArgv(u, 'linux')).toEqual(['xdg-open', u])
})

import { isNpmLsJson, parseGlobalEngineVersion } from './lib'

test('parseGlobalEngineVersion reads the version from npm ls json', () => {
  const out = JSON.stringify({
    name: 'lib',
    dependencies: { '@provengo/vibe-testing': { version: '0.3.4', overridden: false } },
  })
  expect(parseGlobalEngineVersion(out)).toBe('0.3.4')
})

test('parseGlobalEngineVersion: absent package or junk gives undefined', () => {
  expect(parseGlobalEngineVersion('{}')).toBeUndefined()
  expect(parseGlobalEngineVersion(JSON.stringify({ dependencies: {} }))).toBeUndefined()
  expect(parseGlobalEngineVersion('not json')).toBeUndefined()
  expect(isNpmLsJson('{}')).toBe(true)
  expect(isNpmLsJson('')).toBe(false)
})

test('hostArgv wraps in cmd /c on win32 and passes through elsewhere', () => {
  expect(hostArgv('win32', ['a', 'b'])).toEqual(['cmd', '/c', 'a', 'b'])
  expect(hostArgv('linux', ['a', 'b'])).toEqual(['a', 'b'])
  expect(hostArgv('darwin', ['a'])).toEqual(['a'])
})

// Current parse: the first three dotted numbers after an optional ; anything after is ignored.
test('compareEngineVersion: two-part is unparseable, v-prefix and pre-release read as x.y.z', () => {
  expect(compareEngineVersion('1.2', '1.0.0')).toBe('unparseable')
  expect(compareEngineVersion('1.2.3-beta', '1.2.3')).toBe('ok')
  expect(compareEngineVersion('1.2.3-beta', '1.2.4')).toBe('too-old')
  expect(compareEngineVersion('v1.2.3', '1.2.3')).toBe('ok')
})

test('isNpmLsJson: a top-level error is not a usable listing', () => {
  expect(isNpmLsJson(JSON.stringify({ error: { code: 'X' } }))).toBe(false)
})

test('isEngineStale: true only when the MCP is strictly older than the engine', async () => {
  expect(isEngineStale({ engineVersion: '0.5.0', sessionVersion: '0.4.0' })).toBe(true)
  expect(isEngineStale({ engineVersion: '0.5.0', sessionVersion: '0.5.0' })).toBe(false)
  expect(isEngineStale({ engineVersion: '0.5.0', sessionVersion: '0.6.0' })).toBe(false)
})

test('isEngineStale: missing or unknown values never warn', async () => {
  expect(isEngineStale({ engineVersion: '0.5.0', sessionVersion: undefined })).toBe(false)
  expect(isEngineStale({ engineVersion: '0.5.0', sessionVersion: 'unknown' })).toBe(false)
  expect(isEngineStale({ engineVersion: undefined, sessionVersion: '0.4.0' })).toBe(false)
})

test('parseDiscovery: reads the engine version when present', async () => {
  expect(parseDiscovery('{"port":4517,"token":"t","version":"0.5.0"}')).toEqual({ port: 4517, token: 't', version: '0.5.0' })
})

test('parseDiscovery: a file without version still parses port and token', async () => {
  const d = parseDiscovery('{"port":4517,"token":"t"}')
  expect(d?.port).toBe(4517)
  expect(d?.token).toBe('t')
  expect(d?.version).toBeUndefined()
})
import { probeHealth } from './lib'

test('probeHealth: true only on ok, hits /api/health', async () => {
  const urls: string[] = []
  expect(await probeHealth(async (u) => { urls.push(u); return { ok: true, status: 200 } }, 'http://x:1')).toBe(true)
  expect(urls).toEqual(['http://x:1/api/health'])
  expect(await probeHealth(async () => ({ ok: false, status: 500 }), 'http://x:1')).toBe(false)
  expect(await probeHealth(async () => { throw new Error('down') }, 'http://x:1')).toBe(false)
})

import { unwrapGuidance } from './lib'

test('unwrapGuidance: unwraps the { guidance } envelope, else returns the body', () => {
  // The real engine shape: a JSON object with a string guidance field.
  expect(unwrapGuidance('{"guidance":"# Role\\nclean markdown"}')).toBe('# Role\nclean markdown')
  // A plain (non-JSON) body is used verbatim.
  expect(unwrapGuidance('plain text guidance')).toBe('plain text guidance')
  // JSON without a string guidance field is returned unchanged.
  expect(unwrapGuidance('{"other":1}')).toBe('{"other":1}')
  expect(unwrapGuidance('{"guidance":123}')).toBe('{"guidance":123}')
  expect(unwrapGuidance('')).toBe('')
})

import { parseCheckUpdate } from './lib'

test('parseCheckUpdate: valid JSON is parsed', () => {
  expect(parseCheckUpdate('{"updatable":true,"latest":"1.2.3","installed":"1.0.0"}')).toEqual({ updatable: true, latest: '1.2.3' })
  expect(parseCheckUpdate('{"updatable":false,"latest":null,"installed":"1.0.0"}')).toEqual({ updatable: false, latest: null })
})

test('parseCheckUpdate: empty, non-JSON or missing fields are unknown', () => {
  expect(parseCheckUpdate('')).toBeNull()
  expect(parseCheckUpdate('not json')).toBeNull()
  expect(parseCheckUpdate('{"latest":"1.2.3"}')).toBeNull()
  expect(parseCheckUpdate('{"updatable":"yes","latest":"1"}')).toBeNull()
})