import { terminateLaunchedDaemonChild, type LaunchedDaemonChild } from './daemon-launched-child'

export function launchedDaemonChildHandle(
  launched: LaunchedDaemonChild,
  oneShotIsolationAuthToken: string | undefined
): { oneShotIsolationAuthToken: string | undefined; shutdown: () => Promise<void> } {
  return {
    oneShotIsolationAuthToken,
    shutdown: () => terminateLaunchedDaemonChild(launched.child)
  }
}
