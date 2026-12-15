import { BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { windowOfSender } from '../../window/app-window-registry'
import { assertFullTrustDesktopIpcSender } from '../../runtime/rpc/methods/structured-sessions/user-bash/user-bash-gate'

export function assertDesktopHumanOnlyIpc(
  event: IpcMainInvokeEvent,
  call: Parameters<typeof assertFullTrustDesktopIpcSender>[1]
): void {
  assertFullTrustDesktopIpcSender(event, call, {
    fromWebContents: (sender) => BrowserWindow?.fromWebContents?.(sender) ?? null,
    windowOfSender
  })
}
