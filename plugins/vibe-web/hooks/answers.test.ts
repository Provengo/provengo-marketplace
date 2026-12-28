import { askInChatText, CANT_REACH, openPage } from './answers'
import { expect, test } from 'claude-code/testing'
import { answerCommand, answerNeed, canAnswerInline } from './answers'
import type { PaneNeed } from './paneState'

const approval: PaneNeed = { id: 'a1', kind: 'approval', suiteId: 's1', title: 'T', label: 'L' }
const alert: PaneNeed = { id: 'b2', kind: 'alert', suiteId: null, title: 'T', label: 'L' }

test('an approval answers with approve or deny', () => {
  expect(answerCommand(approval, 'approve')).toEqual({ cmd: 'approve', id: 'a1' })
  expect(answerCommand(approval, 'deny')).toEqual({ cmd: 'deny', id: 'a1' })
})

test('an alert answers with dismiss or retry', () => {
  expect(answerCommand(alert, 'dismiss')).toEqual({ cmd: 'dismiss', id: 'b2' })
  expect(answerCommand(alert, 'retry')).toEqual({ cmd: 'retry', id: 'b2' })
})

test('both current kinds can be answered inline', () => {
  expect(canAnswerInline(approval)).toBe(true)
  expect(canAnswerInline(alert)).toBe(true)
})

const card: PaneNeed = { id: 'k1', kind: 'card', chatId: 'c1', cardId: 'k1', suiteId: null, title: 'Confirm', label: 'L' }

test('a card answers with confirm or cancel by chatId and cardId', () => {
  expect(answerCommand(card, 'confirm')).toEqual({ cmd: 'confirm', chatId: 'c1', cardId: 'k1' })
  expect(answerCommand(card, 'cancel')).toEqual({ cmd: 'cancel', chatId: 'c1', cardId: 'k1' })
})

test('a card can be answered inline', () => {
  expect(canAnswerInline(card)).toBe(true)
})

const dataNeed: PaneNeed = { id: 'data-making', kind: 'data', suiteId: null, title: 'Test data', label: 'A login is needed to make test data — pick the default or enter it on the Before I scan page' }

test('a make-test-data wait is not answered inline (replied to on the page)', () => {
  expect(canAnswerInline(dataNeed)).toBe(false)
})

test('answerNeed sends the command when connected', async () => {
  const sent: object[] = []
  const toasts: string[] = []
  await answerNeed(approval, 'approve', { connected: true, send: async c => void sent.push(c), toast: async t => void toasts.push(t) })
  expect(sent).toEqual([{ cmd: 'approve', id: 'a1' }])
  expect(toasts).toEqual([])
})

test('answerNeed toasts and does not send when disconnected', async () => {
  const sent: object[] = []
  const toasts: string[] = []
  await answerNeed(approval, 'approve', { connected: false, send: async c => void sent.push(c), toast: async t => void toasts.push(t) })
  expect(sent).toEqual([])
  expect(toasts).toEqual(["Can't reach Vibe-testing right now."])
})

test('answerNeed toasts when send rejects, and never throws', async () => {
  const toasts: string[] = []
  await answerNeed(alert, 'retry', { connected: true, send: async () => { throw new Error('x') }, toast: async t => void toasts.push(t) })
  expect(toasts).toEqual(["Can't reach Vibe-testing right now."])
})


test('answer in chat names the alert and asks to see its choices', () => {
  const text = askInChatText({ ...alert, label: 'Search needs your answer' })
  expect(text).toContain(alert.id)
  expect(text).toContain('Search needs your answer')
  expect(text).toContain('wait for my answer')
})

test('openPage asks the engine to open the page, and says so when it cannot', async () => {
  const sent: object[] = []
  const toasts: string[] = []
  const io = { send: async (c: object) => void sent.push(c), toast: async (t: string) => void toasts.push(t) }
  await openPage(undefined, { ...io, connected: true })
  await openPage('/site-bugs', { ...io, connected: true })
  await openPage(undefined, { ...io, connected: false })
  await openPage(undefined, { ...io, connected: true, send: async () => { throw new Error('x') } })
  expect(sent).toEqual([{ cmd: 'open-page' }, { cmd: 'open-page', path: '/site-bugs' }])
  expect(toasts).toEqual([CANT_REACH, CANT_REACH])
})
