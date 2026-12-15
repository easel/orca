import { describe, expect, it } from 'vitest'
import { USER_BASH_TERMINAL_ID_PREFIX } from '../../../../shared/native-chat/user-bash/user-bash-terminal-id'
import {
  collectOwnedUserBashPtyIds,
  collectWorktreePtyIds,
  type WorktreePtyCollectionRecord
} from './worktree-pty-collection'

const WORKTREE_ID = 'ws-1'
const PRIVATE_PTY = `${USER_BASH_TERMINAL_ID_PREFIX}capture`
const SHARED_PTY = 'pty-shared'
const hostFence = { resolvedConnectionId: null }

describe('collectWorktreePtyIds user-bash caller scope', () => {
  const ptysById = new Map<string, WorktreePtyCollectionRecord>([
    [
      PRIVATE_PTY,
      {
        ptyId: PRIVATE_PTY,
        worktreeId: WORKTREE_ID,
        connectionId: null,
        connected: true
      }
    ],
    [
      SHARED_PTY,
      {
        ptyId: SHARED_PTY,
        worktreeId: WORKTREE_ID,
        connectionId: null,
        connected: true
      }
    ]
  ])

  it('omits private capture runs for non-owner stop callers', () => {
    const ptyIds = collectWorktreePtyIds(
      [
        { worktreeId: WORKTREE_ID, ptyId: PRIVATE_PTY },
        { worktreeId: WORKTREE_ID, ptyId: SHARED_PTY }
      ],
      ptysById,
      WORKTREE_ID,
      hostFence,
      'host'
    )
    expect(ptyIds.has(PRIVATE_PTY)).toBe(false)
    expect(ptyIds.has(SHARED_PTY)).toBe(true)
  })

  it('includes private capture runs when the local owner stops the workspace', () => {
    expect(
      collectWorktreePtyIds(
        [
          { worktreeId: WORKTREE_ID, ptyId: PRIVATE_PTY },
          { worktreeId: WORKTREE_ID, ptyId: SHARED_PTY }
        ],
        ptysById,
        WORKTREE_ID,
        hostFence,
        'host',
        false,
        true
      )
    ).toEqual(new Set([PRIVATE_PTY, SHARED_PTY]))
  })

  it('isolates private capture ids for a silent owner cleanup pass', () => {
    const leaves = [
      { worktreeId: WORKTREE_ID, ptyId: PRIVATE_PTY },
      { worktreeId: WORKTREE_ID, ptyId: SHARED_PTY }
    ]
    expect(collectOwnedUserBashPtyIds(leaves, ptysById, WORKTREE_ID, hostFence, 'host')).toEqual(
      new Set([PRIVATE_PTY])
    )
  })
})
