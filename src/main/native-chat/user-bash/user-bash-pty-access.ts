import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  requireHumanDesktopRpcCaller,
  type HumanDesktopRpcGateContext
} from '../../runtime/rpc/methods/structured-sessions/user-bash/user-bash-gate'

const USER_BASH_CAPTURE_PTY_IDS = new Set<string>()

export function registerUserBashCapturePty(ptyId: string): void {
  USER_BASH_CAPTURE_PTY_IDS.add(ptyId)
}

export function unregisterUserBashCapturePty(ptyId: string): void {
  USER_BASH_CAPTURE_PTY_IDS.delete(ptyId)
}

export function isUserBashCapturePty(ptyId: string | null | undefined): boolean {
  return typeof ptyId === 'string' && USER_BASH_CAPTURE_PTY_IDS.has(ptyId)
}

export function resolveTerminalPtyId(runtime: OrcaRuntimeService, handle: string): string | null {
  try {
    return runtime.resolveLiveLeafForHandle(handle)?.ptyId ?? null
  } catch {
    return null
  }
}

/** User-bash capture PTYs are readable and writable only from the verified local desktop UI. */
export function assertHumanDesktopUserBashTerminalAccess(
  ctx: HumanDesktopRpcGateContext,
  runtime: OrcaRuntimeService,
  handle: string
): void {
  const ptyId = resolveTerminalPtyId(runtime, handle)
  if (!isUserBashCapturePty(ptyId)) {
    return
  }
  requireHumanDesktopRpcCaller(ctx)
}
