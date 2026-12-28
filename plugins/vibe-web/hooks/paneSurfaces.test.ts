import { expect, test } from 'claude-code/testing'
import { notePaneDrawn, paneShownOn, resetPaneSurfaces } from './paneSurfaces'

test('the terminal is covered by isPlaced; another surface only once it drew the pane', () => {
  resetPaneSurfaces()
  expect(paneShownOn('terminal', true)).toBe(true)
  expect(paneShownOn('desktop', true)).toBe(false)
  expect(notePaneDrawn('desktop')).toBe(true)
  expect(notePaneDrawn('desktop')).toBe(false)
  expect(paneShownOn('desktop', true)).toBe(true)
  expect(paneShownOn('mobile', true)).toBe(false)
  expect(paneShownOn('desktop', false)).toBe(false)
  resetPaneSurfaces()
})
