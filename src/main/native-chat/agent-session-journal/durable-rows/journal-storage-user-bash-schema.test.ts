import { describe, expect, it } from 'vitest'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  userBashBody,
  type UserBashJournalRecord
} from '../../../../shared/native-chat/user-bash/user-bash-journal-item'
import { storedItemBody } from './journal-storage-schema'

const stored = (body: AgentJournalItemBody): AgentJournalItemBody =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the storage schema parses exactly the journal body shape.
  storedItemBody.parse(JSON.parse(JSON.stringify(body))) as AgentJournalItemBody

const FULL_RECORD: UserBashJournalRecord = {
  runId: 'run-1',
  ptyId: 'pty-1',
  command: 'echo hi',
  cwd: '/repo',
  state: 'completed',
  exitCode: 0,
  startedAt: 1,
  completedAt: 2,
  output: { head: 'hi\n', byteLength: 3, digest: 'd', truncated: false },
  spillPath: '/tmp/spill',
  usedAlternateScreen: true,
  excluded: true,
  readWith: 'msg-1'
}

describe('stored user bash rows', () => {
  it('round-trips a full userBash status through journal storage', () => {
    const read = stored(userBashBody(FULL_RECORD))
    expect(read).toEqual(userBashBody(FULL_RECORD))
  })

  it('reads an older row that omitted newer optional keys', () => {
    const { spillPath, usedAlternateScreen, excluded, readWith, ...older } = FULL_RECORD
    void spillPath
    void usedAlternateScreen
    void excluded
    void readWith
    const read = stored(userBashBody(older))
    expect(read).toEqual(userBashBody(older))
  })
})
