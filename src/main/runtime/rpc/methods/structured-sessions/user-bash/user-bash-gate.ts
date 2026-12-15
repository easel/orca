import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../../../shared/remote-runtime/cli-agent-caller-capability'
import { RUNTIME_RPC_CALL_IN_PARTS_METHOD } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import type { RpcContext } from '../../../core'

export const HUMAN_ONLY_RPC_METHODS: ReadonlySet<string> = new Set([
  'agentSession.startUserBash',
  'agentSession.excludeUserBash'
])

const FULL_TRUST_WINDOW_KINDS: ReadonlySet<string> = new Set([
  'main',
  'workspace',
  'project',
  'bot',
  'tab'
])

const DESKTOP_RENDERER_CLIENT_ID = 'desktop-renderer'
const DESKTOP_RENDERER_CONNECTION_ID_RE = /^desktop-renderer:\d+:\d+$/
const MAX_STAGED_WRAPPER_DEPTH = 4

export class HumanOnlyRpcForbiddenError extends Error {
  readonly code = 'forbidden' as const

  constructor(message: string) {
    super(message)
    this.name = 'HumanOnlyRpcForbiddenError'
  }
}

export function isHumanOnlyRpcMethod(method: unknown): method is string {
  return typeof method === 'string' && HUMAN_ONLY_RPC_METHODS.has(method)
}

/** Resolves a human-only method targeted directly or wrapped inside `rpc.callInParts`. */
export function resolveTargetedHumanOnlyRpcMethod(
  method: unknown,
  params?: unknown
): string | null {
  if (isHumanOnlyRpcMethod(method)) {
    return method
  }
  let currentMethod = method
  let currentParams = params
  for (let depth = 0; depth < MAX_STAGED_WRAPPER_DEPTH; depth += 1) {
    if (currentMethod !== RUNTIME_RPC_CALL_IN_PARTS_METHOD) {
      return null
    }
    if (!currentParams || typeof currentParams !== 'object' || !('method' in currentParams)) {
      return null
    }
    const innerMethod: unknown = Reflect.get(currentParams, 'method')
    if (isHumanOnlyRpcMethod(innerMethod)) {
      return innerMethod
    }
    currentMethod = innerMethod
    currentParams = 'params' in currentParams ? Reflect.get(currentParams, 'params') : undefined
  }
  return currentMethod === RUNTIME_RPC_CALL_IN_PARTS_METHOD
    ? RUNTIME_RPC_CALL_IN_PARTS_METHOD
    : null
}

export type DesktopIpcSenderLike = {
  readonly id: number
  isDestroyed(): boolean
  getType(): string
  readonly mainFrame: unknown
}

export type DesktopIpcEventLike<TSender extends DesktopIpcSenderLike = DesktopIpcSenderLike> = {
  readonly sender: TSender
  readonly senderFrame: unknown
}

export type RegisteredAppWindowLike = {
  readonly kind: string
  readonly trust: string
  readonly webContentsId: number
  readonly window: { readonly webContents: unknown }
}

export type DesktopIpcTrustLookup<TSender extends DesktopIpcSenderLike = DesktopIpcSenderLike> = {
  fromWebContents: (sender: TSender) => { readonly webContents: unknown } | null
  windowOfSender: (sender: TSender) => RegisteredAppWindowLike | null | undefined
}

export type RpcMethodInvocationLike = {
  readonly method: unknown
  readonly params?: unknown
}

/** Fail-closed desktop IPC gate: requires a live full-trust app window's main frame. */
export function assertFullTrustDesktopIpcSender<
  TSender extends DesktopIpcSenderLike = DesktopIpcSenderLike
>(
  event: DesktopIpcEventLike<TSender> | null | undefined,
  call: RpcMethodInvocationLike,
  lookup: DesktopIpcTrustLookup<TSender>
): void {
  const targeted = resolveTargetedHumanOnlyRpcMethod(call.method, call.params)
  if (!targeted) {
    return
  }
  const sender = event?.sender
  if (
    !sender ||
    sender.isDestroyed() ||
    event.senderFrame === null ||
    event.senderFrame === undefined ||
    event.senderFrame !== sender.mainFrame ||
    sender.getType() !== 'window'
  ) {
    throw new HumanOnlyRpcForbiddenError(
      `Method '${targeted}' requires a live desktop host window main frame`
    )
  }
  const ownerWindow = lookup.fromWebContents(sender)
  if (!ownerWindow || ownerWindow.webContents !== sender) {
    throw new HumanOnlyRpcForbiddenError(`Method '${targeted}' requires a BrowserWindow main frame`)
  }
  const registered = lookup.windowOfSender(sender)
  if (
    !registered ||
    registered.trust !== 'full' ||
    !FULL_TRUST_WINDOW_KINDS.has(registered.kind) ||
    registered.webContentsId !== sender.id ||
    registered.window.webContents !== sender
  ) {
    throw new HumanOnlyRpcForbiddenError(
      `Method '${targeted}' requires a registered full-trust desktop window`
    )
  }
}

/** Remote window calls and subscriptions must also refuse teammate-view selectors after unwrapping. */
export function assertFullTrustRemoteIpcCall<
  TSender extends DesktopIpcSenderLike = DesktopIpcSenderLike
>(
  event: DesktopIpcEventLike<TSender> | null | undefined,
  call: RpcMethodInvocationLike,
  isTeammateView: boolean,
  lookup: DesktopIpcTrustLookup<TSender>
): void {
  const targeted = resolveTargetedHumanOnlyRpcMethod(call.method, call.params)
  if (!targeted) {
    return
  }
  assertFullTrustDesktopIpcSender(event, call, lookup)
  if (isTeammateView) {
    throw new HumanOnlyRpcForbiddenError(`Method '${targeted}' is not available in a teammate view`)
  }
}

export type HumanDesktopRpcGateContext = Pick<
  RpcContext,
  | 'caller'
  | 'callerScope'
  | 'plugin'
  | 'orchestrationCaller'
  | 'clientKind'
  | 'clientId'
  | 'connectionId'
  | 'pairedDeviceId'
  | 'pairedDeviceParentId'
  | 'clientCapabilities'
>

/** Fail-closed RPC gate: admits only positive, transport-proven local desktop-window IPC calls. */
export function requireHumanDesktopRpcCaller(ctx: HumanDesktopRpcGateContext): void {
  if (ctx.plugin !== undefined) {
    throw new HumanOnlyRpcForbiddenError('Plugins cannot invoke human-only shell methods')
  }
  if (ctx.orchestrationCaller !== undefined) {
    throw new HumanOnlyRpcForbiddenError(
      'Orchestration callers cannot invoke human-only shell methods'
    )
  }
  if (ctx.clientCapabilities?.includes(CLI_AGENT_CALLER_CLIENT_CAPABILITY)) {
    throw new HumanOnlyRpcForbiddenError('Agent CLI callers cannot invoke human-only shell methods')
  }
  if (
    ctx.caller?.kind !== 'desktop' ||
    ctx.clientKind !== 'runtime' ||
    ctx.clientId !== DESKTOP_RENDERER_CLIENT_ID ||
    typeof ctx.connectionId !== 'string' ||
    !DESKTOP_RENDERER_CONNECTION_ID_RE.test(ctx.connectionId) ||
    ctx.pairedDeviceId !== undefined ||
    ctx.pairedDeviceParentId !== undefined
  ) {
    throw new HumanOnlyRpcForbiddenError(
      'Human-only shell methods require a verified local desktop UI IPC caller'
    )
  }
  if (ctx.callerScope !== undefined && ctx.callerScope.kind !== 'owner') {
    throw new HumanOnlyRpcForbiddenError('Desktop caller scope must be owner')
  }
}

export function isHumanDesktopRpcCaller(ctx: HumanDesktopRpcGateContext): boolean {
  try {
    requireHumanDesktopRpcCaller(ctx)
    return true
  } catch {
    return false
  }
}
