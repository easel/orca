import { expect, it } from 'vitest'
import {
  CLAUDE_UNCHECKED_REPLY,
  CLAUDE_UNCHECKED_RESULT,
  CLAUDE_UNCHECKED_SENTENCE,
  claudeResultStatusRow
} from '../../native-chat/transcript/notices/claude-unchecked-actions-result.test-fixture'
import {
  userBashBody,
  type UserBashJournalRecord
} from '../../native-chat/user-bash/user-bash-journal-item'
import { structuredAgentSessionStatusBlock } from './structured-agent-session-status-block'

const USER_BASH_RECORD: UserBashJournalRecord = {
  runId: 'run-1',
  ptyId: 'pty-1',
  command: 'echo hi',
  cwd: '/repo',
  state: 'completed',
  exitCode: 0,
  startedAt: 1,
  completedAt: 2,
  output: { head: 'hi\n', byteLength: 3, digest: 'abc', truncated: false }
}

// Older hosts wrote the result frame's own text, the reply, as the error row.
function legacyRow(result: Record<string, unknown>) {
  return structuredAgentSessionStatusBlock(
    claudeResultStatusRow(result, { text: String(result.result) })
  )
}

it('reads a stored unchecked-actions row as that failure, not the reply', () => {
  const block = legacyRow(CLAUDE_UNCHECKED_RESULT)
  expect(block.text).toBe(CLAUDE_UNCHECKED_SENTENCE)
  expect(block.failure?.kind).toBe('permissionCheckUnavailable')
  expect(block.providerFrame?.payload.head).toContain(CLAUDE_UNCHECKED_REPLY)
})

it('projects a user bash status row onto its text block', () => {
  const block = structuredAgentSessionStatusBlock(userBashBody(USER_BASH_RECORD))
  expect(block.presentation).toBe('user-bash')
  expect(block.userBash).toEqual(USER_BASH_RECORD)
})

it('leaves a stored API error row as written', () => {
  const block = legacyRow({
    ...CLAUDE_UNCHECKED_RESULT,
    result: 'API Error: 529 Overloaded',
    errors: []
  })
  expect(block.text).toBe('API Error: 529 Overloaded')
  expect(block.failure).toBeUndefined()
})
