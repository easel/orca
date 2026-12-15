import { describe, expect, it } from 'vitest'
import { USER_BASH_TERMINAL_ID_PREFIX } from '../../../../shared/native-chat/user-bash/user-bash-terminal-id'
import { stripPrivateTerminalSleepClientEvent } from './private-terminal-sleep-client-event'

const PRIVATE_PTY = `${USER_BASH_TERMINAL_ID_PREFIX}sleep`
const SHARED_PTY = 'pty-shared'
const PRIVATE_HANDLE = `term_${PRIVATE_PTY}`
const SHARED_HANDLE = 'term_shared'

describe('stripPrivateTerminalSleepClientEvent', () => {
  it('drops private pty ids and handles for non-desktop listeners', () => {
    expect(
      stripPrivateTerminalSleepClientEvent(
        {
          type: 'worktreeTerminalSleepState',
          worktreeId: 'ws-1',
          generation: 1,
          phase: 'started',
          ptyIds: [PRIVATE_PTY, SHARED_PTY],
          terminalHandles: [PRIVATE_HANDLE, SHARED_HANDLE]
        },
        () => null
      )
    ).toEqual({
      type: 'worktreeTerminalSleepState',
      worktreeId: 'ws-1',
      generation: 1,
      phase: 'started',
      ptyIds: [SHARED_PTY],
      terminalHandles: [SHARED_HANDLE]
    })
  })

  it('resolves opaque handles that still name a private capture run', () => {
    expect(
      stripPrivateTerminalSleepClientEvent(
        {
          type: 'worktreeTerminalSleepState',
          worktreeId: 'ws-1',
          generation: 1,
          phase: 'committed',
          ptyIds: [SHARED_PTY],
          terminalHandles: ['term_opaque']
        },
        (handle) => (handle === 'term_opaque' ? PRIVATE_PTY : null)
      ).terminalHandles
    ).toEqual([])
  })

  it('drops opaque handles when live resolve fails but sleep-time mapping names a private run', () => {
    expect(
      stripPrivateTerminalSleepClientEvent(
        {
          type: 'worktreeTerminalSleepState',
          worktreeId: 'ws-1',
          generation: 1,
          phase: 'committed',
          ptyIds: [SHARED_PTY],
          terminalHandles: ['term_opaque_sleep']
        },
        (handle) => (handle === 'term_opaque_sleep' ? PRIVATE_PTY : null)
      ).terminalHandles
    ).toEqual([])
  })
})
