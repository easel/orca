import type { AgentJournalRenderItem } from '../../agent-session/journal/agent-session-journal-types'
import { latestAgentSessionContextClearSequence } from '../../agent-session/conversation-context/agent-session-context-clear'
import type { automationResultMarks } from '../../bots/bot-automation-result-marks'
import { withAutomationResultMarks } from '../../bots/bot-automation-result-marks'
import type { NativeChatMessage } from '../native-chat-types'
import { userBashOf } from './user-bash-journal-item'

/** Unread bash rows a later /clear left out of the agent's context: they never ride. */
export function userBashClearedItemIds(items: readonly AgentJournalRenderItem[]): Set<string> {
  const cleared = new Set<string>()
  const floor = latestAgentSessionContextClearSequence(items)
  for (const { body, itemId, sequence } of items) {
    const record = body.kind === 'status' ? userBashOf(body) : null
    if (record?.readWith === undefined && sequence < floor) {
      cleared.add(itemId)
    }
  }
  return cleared
}

export function withRideAlongContextMarks(
  message: NativeChatMessage,
  automation: ReturnType<typeof automationResultMarks>,
  clearedUserBash: ReadonlySet<string>
): NativeChatMessage {
  return withUserBashClearedMarks(withAutomationResultMarks(message, automation), clearedUserBash)
}

export function withUserBashClearedMarks(
  message: NativeChatMessage,
  cleared: ReadonlySet<string>
): NativeChatMessage {
  if (!cleared.has(message.id)) {
    return message
  }
  return {
    ...message,
    blocks: message.blocks.map((block) =>
      block.type === 'text' && block.userBash ? { ...block, userBashCleared: true as const } : block
    )
  }
}
