import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { isUserBashTerminalId } from '../../../shared/native-chat/user-bash/user-bash-terminal-id'
import {
  requireHumanDesktopRpcCaller,
  type HumanDesktopRpcGateContext
} from '../../runtime/rpc/methods/structured-sessions/user-bash/user-bash-gate'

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
  if (isUserBashTerminalId(handle) || isUserBashTerminalId(resolveTerminalPtyId(runtime, handle))) {
    requireHumanDesktopRpcCaller(ctx)
  }
}

function hasDesktopOnlyTerminalIdentity(value: unknown, seen = new WeakSet<object>()): boolean {
  if (typeof value === 'string') {
    return isUserBashTerminalId(value)
  }
  if (!value || typeof value !== 'object') {
    return false
  }
  if (seen.has(value)) {
    return false
  }
  seen.add(value)
  if (Array.isArray(value)) {
    return value.some((entry) => hasDesktopOnlyTerminalIdentity(entry, seen))
  }
  return Object.values(value).some((entry) => hasDesktopOnlyTerminalIdentity(entry, seen))
}

export function assertUserBashRpcTarget(
  context: HumanDesktopRpcGateContext,
  runtime: OrcaRuntimeService,
  method: string,
  params: unknown
): void {
  if (!params || typeof params !== 'object') {
    return
  }
  if ('terminal' in params && typeof params.terminal === 'string') {
    assertHumanDesktopUserBashTerminalAccess(context, runtime, params.terminal)
  }
  if (method.startsWith('orchestration.')) {
    for (const key of ['from', 'to', 'terminalHandle', 'callerTerminalHandle'] as const) {
      const target: unknown = Reflect.get(params, key)
      if (typeof target === 'string') {
        assertHumanDesktopUserBashTerminalAccess(context, runtime, target)
      }
    }
  }
  if (
    hasDesktopOnlyTerminalIdentity(params) ||
    (method === 'layout.apply' &&
      'command' in params &&
      params.command !== null &&
      typeof params.command === 'object' &&
      hasDesktopOnlyTerminalIdentity(params.command))
  ) {
    requireHumanDesktopRpcCaller(context)
  }
}
