import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../agent-session/journal/agent-session-journal-types'
import { structuredAgentSessionStatusBlock } from '../../agent-session/view/structured-agent-session-status-block'
import { userBashBody } from './user-bash-journal-item'
import { userBashClearedItemIds, withUserBashClearedMarks } from './native-chat-user-bash-marks'

const RUN = {
  runId: 'run-1',
  ptyId: 'pty-1',
  command: 'id',
  cwd: '/repo',
  state: 'completed' as const,
  exitCode: 0,
  startedAt: 1,
  completedAt: 2
}

function bashRow(sequence: number): AgentJournalRenderItem {
  return {
    itemId: `bash-${sequence}`,
    revision: 1,
    sequence,
    observedAt: sequence,
    body: userBashBody(RUN)
  }
}

function contextClear(sequence: number): AgentJournalRenderItem {
  return {
    itemId: `clear-${sequence}`,
    revision: 1,
    sequence,
    observedAt: sequence,
    body: {
      kind: 'status',
      text: 'Context cleared',
      presentation: 'context-cleared',
      contextClear: { operationId: 'clear-1', afterFence: 1, clearedAt: 2 }
    }
  }
}

describe('user bash context-clear marks', () => {
  it('marks unread bash rows before a /clear', () => {
    const items = [bashRow(1), contextClear(2), bashRow(3)]
    expect([...userBashClearedItemIds(items)]).toEqual(['bash-1'])
  })

  it('projects userBashCleared onto transcript blocks', () => {
    const message = {
      id: 'bash-1',
      role: 'system' as const,
      timestamp: 1,
      source: 'transcript' as const,
      blocks: [structuredAgentSessionStatusBlock(userBashBody(RUN))]
    }
    const marked = withUserBashClearedMarks(message, new Set(['bash-1']))
    expect(marked.blocks[0]).toMatchObject({ userBashCleared: true })
  })
})
