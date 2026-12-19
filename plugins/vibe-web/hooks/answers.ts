import type { PaneNeed } from './paneState'

export type AnswerAction = 'approve' | 'deny' | 'dismiss' | 'retry'

// The watch stdin command for one answer; `id` is the need's own id.
export function answerCommand(need: PaneNeed, action: AnswerAction): { cmd: string; id: string } {
  return { cmd: action, id: need.id }
}

// True when a need can be answered with a button press. Both current kinds can (an approval gets
// Yes/No, an alert gets Dismiss/Try again). The false branch guards a future need that wants
// free text, which stays "open in the page".
export function canAnswerInline(need: PaneNeed): boolean {
  return need.kind === 'approval' || need.kind === 'alert'
}

export const CANT_REACH = "Can't reach Vibe-testing right now."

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
