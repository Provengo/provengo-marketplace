import { expect, test } from 'claude-code/testing'
import { bashTouchesEngineOwned, isEngineAgentValue, isEngineOwnedPath } from './guard'

const D = 'C:/proj/shop'

test('isEngineOwnedPath: the engine files are owned', async () => {
  expect(isEngineOwnedPath(D, `${D}/.vibe/engine.json`)).toBe(true)
  expect(isEngineOwnedPath(D, `${D}/.vibe/state.json`)).toBe(true)
  expect(isEngineOwnedPath(D, `${D}/.vibe/suites/a/story.json`)).toBe(true)
  expect(isEngineOwnedPath(D, `${D}/vibe.json`)).toBe(true)
  expect(isEngineOwnedPath(D, `${D}/.vibe`)).toBe(true)
})

test('isEngineOwnedPath: the person\'s own files and look-alikes are not', async () => {
  expect(isEngineOwnedPath(D, `${D}/notes.md`)).toBe(false)
  expect(isEngineOwnedPath(D, `${D}/.vibexyz/a`)).toBe(false)
  expect(isEngineOwnedPath(D, `${D}/notvibe.json`)).toBe(false)
  expect(isEngineOwnedPath(D, `${D}/sub/vibe.json`)).toBe(false)
  expect(isEngineOwnedPath(D, `${D}/src/.vibe/x`)).toBe(false)
  expect(isEngineOwnedPath(D, 'C:/other/.vibe/x')).toBe(false)
})

test('isEngineOwnedPath: paths are normalized', async () => {
  expect(isEngineOwnedPath('C:\\proj\\shop', 'C:\\proj\\shop\\.vibe\\x')).toBe(true)
  expect(isEngineOwnedPath(D, 'C:\\proj\\shop/.vibe\\x')).toBe(true)
  expect(isEngineOwnedPath(D, `${D}/sub/../.vibe/x`)).toBe(true)
  expect(isEngineOwnedPath(D, `${D}/.vibe/../notes.md`)).toBe(false)
  expect(isEngineOwnedPath(D, `${D}/./vibe.json`)).toBe(true)
  expect(isEngineOwnedPath(D, 'c:/PROJ/Shop/.VIBE/x')).toBe(true)
  expect(isEngineOwnedPath(D, '.vibe/state.json')).toBe(true)
  expect(isEngineOwnedPath('/home/me/p/', '/home/me/p/.vibe/a')).toBe(true)
})

test('isEngineOwnedPath: a .. escape out of the project is not owned', async () => {
  expect(isEngineOwnedPath(D, `/../outside/.vibe/x`)).toBe(false)
  expect(isEngineOwnedPath(D, '../shop2/.vibe/x')).toBe(false)
})

test('isEngineOwnedPath: exotic path shapes fail closed', async () => {
  expect(isEngineOwnedPath('C:\\proj\\shop', '\\\\?\\C:\\proj\\shop\\.vibe\\engine.json')).toBe(true)
  expect(isEngineOwnedPath(D, '\\\\.\\C:\\proj\\shop\\.VIBE\\x')).toBe(true)
  expect(isEngineOwnedPath(D, '\\\\server\\share\\proj\\shop\\.vibe\\x')).toBe(true)
  expect(isEngineOwnedPath(D, '\\\\?\\UNC\\server\\share\\vibe.json')).toBe(true)
  expect(isEngineOwnedPath(D, '//server/share/.vibe/x')).toBe(true)
  expect(isEngineOwnedPath(D, `${D}/vibe.json`)).toBe(true)
  expect(isEngineOwnedPath(D, '\\\\?\\C:\\proj\\shop\\src\\app.ts')).toBe(false)
  expect(isEngineOwnedPath(D, `${D}/src/app.ts`)).toBe(false)
  expect(isEngineOwnedPath(D, `${D}/README.md`)).toBe(false)
})

test('bashTouchesEngineOwned: quote-spliced tokens are rejoined', async () => {
  expect(bashTouchesEngineOwned(D, 'rm .vi"be"/state.json')).toBe(true)
  expect(bashTouchesEngineOwned(D, "rm .v'i'be/state.json")).toBe(true)
  expect(bashTouchesEngineOwned(D, 'echo "hi" > notes.md')).toBe(false)
})

test('isEngineOwnedPath: no project directory means nothing to protect', async () => {
  expect(isEngineOwnedPath('', `${D}/.vibe/engine.json`)).toBe(false)
  expect(isEngineOwnedPath(undefined, '.vibe/engine.json')).toBe(false)
  expect(isEngineOwnedPath(D, '')).toBe(false)
})

test('bashTouchesEngineOwned: finds an engine file in a command', async () => {
  expect(bashTouchesEngineOwned(D, 'echo {} > .vibe/state.json')).toBe(true)
  expect(bashTouchesEngineOwned(D, `rm -rf "${D}/.vibe"`)).toBe(true)
  expect(bashTouchesEngineOwned(D, 'sed -i s/a/b/ vibe.json')).toBe(true)
  expect(bashTouchesEngineOwned(D, 'cp x C:\\proj\\shop\\.vibe\\engine.json')).toBe(true)
  expect(bashTouchesEngineOwned(D, 'tee --out=.vibe/x < in')).toBe(true)
})

test('bashTouchesEngineOwned: catches PowerShell-style commands', async () => {
  expect(bashTouchesEngineOwned('C:/proj', 'Get-Content .vibe\\state.json')).toBe(true)
  expect(bashTouchesEngineOwned('C:/proj', 'Get-Content vibe.json')).toBe(true)
  expect(bashTouchesEngineOwned('C:/proj', 'Get-ChildItem .')).toBe(false)
})

test('bashTouchesEngineOwned: other commands fall through', async () => {
  expect(bashTouchesEngineOwned(D, 'ls -la')).toBe(false)
  expect(bashTouchesEngineOwned(D, 'echo hi > notes.md')).toBe(false)
  expect(bashTouchesEngineOwned(D, 'cat notvibe.json .vibexyz/a')).toBe(false)
  expect(bashTouchesEngineOwned('', 'rm .vibe/state.json')).toBe(false)
})

test('isEngineAgentValue: any non-empty value marks an engine agent', async () => {
  expect(isEngineAgentValue('http://127.0.0.1:1/hook')).toBe(true)
  expect(isEngineAgentValue('')).toBe(false)
  expect(isEngineAgentValue(undefined)).toBe(false)
  expect(isEngineAgentValue(null)).toBe(false)
})
