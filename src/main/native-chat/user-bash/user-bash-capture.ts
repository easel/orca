import { capUserBashOutput } from '../../../shared/native-chat/user-bash/user-bash-limits'
import type { AgentJournalBoundedPayload } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { writeUserBashSpill } from './user-bash-spill'

export type UserBashCaptureResult = {
  output: AgentJournalBoundedPayload
  spillPath: string
  lines: string[]
  usedAlternateScreen: boolean
  exitCode: number | null
}

export type UserBashCaptureRuntime = {
  holdHeadlessTerminalThroughExit(ptyId: string): () => void
  readHeadlessNormalBufferText(
    ptyId: string
  ): Promise<{ lines: string[]; usedAlternateScreen: boolean } | null>
}

/**
 * Holds the headless model through exit. Call `finish` after the PTY exits and `dispose` in a
 * `finally`, so the read still sees the drained normal buffer.
 */
export function attachUserBashCapture(
  runtime: UserBashCaptureRuntime,
  args: { ptyId: string }
): {
  dispose: () => void
  finish: (exitCode?: number | null) => Promise<UserBashCaptureResult | null>
} {
  const release = runtime.holdHeadlessTerminalThroughExit(args.ptyId)
  let released = false
  return {
    dispose() {
      if (released) {
        return
      }
      released = true
      release()
    },
    async finish(exitCode = null) {
      const read = await runtime.readHeadlessNormalBufferText(args.ptyId)
      if (!read) {
        return null
      }
      const text = read.lines.join('\n')
      return {
        output: capUserBashOutput(text),
        spillPath: await writeUserBashSpill(text),
        lines: read.lines,
        usedAlternateScreen: read.usedAlternateScreen,
        exitCode
      }
    }
  }
}
