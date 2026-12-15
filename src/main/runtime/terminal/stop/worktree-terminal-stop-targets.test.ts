import { describe, expect, it, vi } from 'vitest'
import { USER_BASH_TERMINAL_ID_PREFIX } from '../../../../shared/native-chat/user-bash/user-bash-terminal-id'
import { OrcaRuntimeWithStopExactTerminalsForWorktree } from './worktree-terminal-stop-targets'

describe('stopUnrecordedUserBashPty', () => {
  it('falls back to kill when stopAndWait does not confirm exit', async () => {
    const kill = vi.fn(() => true)
    const ptyId = `${USER_BASH_TERMINAL_ID_PREFIX}orphan`
    const runtime = {
      ptyController: {
        stopAndWait: vi.fn(async () => false),
        kill
      }
    }

    await expect(
      OrcaRuntimeWithStopExactTerminalsForWorktree.prototype.stopUnrecordedUserBashPty.call(
        runtime,
        ptyId
      )
    ).resolves.toBe(true)
    expect(kill).toHaveBeenCalledWith(ptyId)
  })
})
