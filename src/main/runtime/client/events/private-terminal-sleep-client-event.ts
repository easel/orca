import { isUserBashTerminalId } from '../../../../shared/native-chat/user-bash/user-bash-terminal-id'
import type { RuntimeClientEvent } from '../../../../shared/remote-runtime/session-graph/runtime-client-events'

function namesPrivateTerminal(
  id: string,
  resolvePtyId: (handle: string) => string | null
): boolean {
  return isUserBashTerminalId(id) || isUserBashTerminalId(resolvePtyId(id) ?? '')
}

/** Paired and mobile listeners never learn private capture pty ids or their handles. */
export function stripPrivateTerminalSleepClientEvent(
  event: Extract<RuntimeClientEvent, { type: 'worktreeTerminalSleepState' }>,
  resolvePtyId: (handle: string) => string | null
): Extract<RuntimeClientEvent, { type: 'worktreeTerminalSleepState' }> {
  const ptyIds = event.ptyIds.filter((ptyId) => !isUserBashTerminalId(ptyId))
  const terminalHandles = event.terminalHandles.filter(
    (handle) => !namesPrivateTerminal(handle, resolvePtyId)
  )
  if (
    ptyIds.length === event.ptyIds.length &&
    terminalHandles.length === event.terminalHandles.length
  ) {
    return event
  }
  return { ...event, ptyIds, terminalHandles }
}
