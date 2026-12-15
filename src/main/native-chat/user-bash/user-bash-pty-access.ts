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

export function resolveTerminalPtyIdForSleepClientEvent(
  runtime: OrcaRuntimeService,
  handle: string,
  worktreeId: string
): string | null {
  return (
    resolveTerminalPtyId(runtime, handle) ??
    runtime.resolveRecordedTerminalSleepPtyId(handle, worktreeId)
  )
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

function namesPrivateTerminal(value: string, runtime?: OrcaRuntimeService): boolean {
  if (isUserBashTerminalId(value)) {
    return true
  }
  if (!runtime) {
    return false
  }
  const resolved = resolveTerminalPtyId(runtime, value)
  return resolved !== null && isUserBashTerminalId(resolved)
}

function hasDesktopOnlyTerminalIdentity(
  value: unknown,
  runtime: OrcaRuntimeService | undefined,
  seen = new WeakSet<object>()
): boolean {
  if (typeof value === 'string') {
    return namesPrivateTerminal(value, runtime)
  }
  if (!value || typeof value !== 'object') {
    return false
  }
  if (seen.has(value)) {
    return false
  }
  seen.add(value)
  if (Array.isArray(value)) {
    return value.some((entry) => hasDesktopOnlyTerminalIdentity(entry, runtime, seen))
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === 'string' && namesPrivateTerminal(key, runtime)) {
      return true
    }
    if (hasDesktopOnlyTerminalIdentity(Reflect.get(value, key), runtime, seen)) {
      return true
    }
  }
  return false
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
    hasDesktopOnlyTerminalIdentity(params, runtime) ||
    (method === 'layout.apply' &&
      'command' in params &&
      params.command !== null &&
      typeof params.command === 'object' &&
      hasDesktopOnlyTerminalIdentity(params.command, runtime))
  ) {
    requireHumanDesktopRpcCaller(context)
  }
}
