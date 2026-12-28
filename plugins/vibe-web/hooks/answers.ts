import type { PaneNeed } from './paneState'

export type AnswerAction = 'approve' | 'deny' | 'dismiss' | 'retry' | 'confirm' | 'cancel'

// The watch stdin command for one answer. An approval/alert carries the need's own `id`; a card
// carries `chatId` + `cardId` (the watch routes it to the chat card confirm/cancel endpoint).
export function answerCommand(
  need: PaneNeed,
  action: AnswerAction,
): { cmd: string; id: string } | { cmd: string; chatId: string | undefined; cardId: string | undefined } {
  if (need.kind === 'card') return { cmd: action, chatId: need.chatId, cardId: need.cardId }
  return { cmd: action, id: need.id }
}

// True when a need can be answered with a button press (approval → Yes/No, alert → Dismiss/Try
// again, card → Yes/No). A 'data' need (a make-test-data wait) returns false: it is answered in
// chat via the assistant or on the Before I scan page, so the pane shows "Answer in chat, or open the page".
export function canAnswerInline(need: PaneNeed): boolean {
  return need.kind === 'approval' || need.kind === 'alert' || need.kind === 'card'
}

export const CANT_REACH = "Can't reach Vibe-testing right now."

// The message "Answer in chat" enters for the person: the assistant then shows the question here.
export function askInChatText(need: PaneNeed): string {
  const which = need.kind === 'alert' ? `the Vibe-testing alert ${need.id}` : 'the Vibe-testing step that is waiting for me'
  return `I want to answer ${which}: "${need.label}". Show me what it asks and my choices here in the chat, then wait for my answer.`
}

// Opens the app's page in the browser, through the engine: outside a terminal only https links are
// clickable, and the page is a local http address.
export async function openPage(
  path: string | undefined,
  io: { connected: boolean; send(cmd: object): Promise<void>; toast(text: string): Promise<unknown> | void },
): Promise<void> {
  try {
    if (io.connected) return await io.send(path === undefined ? { cmd: 'open-page' } : { cmd: 'open-page', path })
    await io.toast(CANT_REACH)
  } catch {
    try {
      await io.toast(CANT_REACH)
    } catch {
      // Nothing more to do.
    }
  }
}

// The press handler, with its send and toast passed in. Never throws. When the link is down
// nothing is sent and the need stays where it is.
export async function answerNeed(
  need: PaneNeed,
  action: AnswerAction,
  io: { connected: boolean; send(cmd: object): Promise<void>; toast(text: string): Promise<unknown> | void },
): Promise<void> {
  try {
    if (!io.connected) {
      await io.toast(CANT_REACH)
      return
    }
    await io.send(answerCommand(need, action))
  } catch {
    try {
      await io.toast(CANT_REACH)
    } catch {
      // Nothing more to do.
    }
  }
}
