import { describe, expect, it } from 'vitest'
import {
  isUserBashTerminalId,
  USER_BASH_TERMINAL_ID_PREFIX
} from '../../../../shared/native-chat/user-bash/user-bash-terminal-id'

describe('worktree sleep resume capture targets', () => {
  it('never captures private one-shot capture runs for wake replay', () => {
    const livePtyIds = new Set([`${USER_BASH_TERMINAL_ID_PREFIX}run`, 'pty-shared'])
    const resumeTargets = new Set([...livePtyIds].filter((ptyId) => !isUserBashTerminalId(ptyId)))
    expect(resumeTargets).toEqual(new Set(['pty-shared']))
  })
})
