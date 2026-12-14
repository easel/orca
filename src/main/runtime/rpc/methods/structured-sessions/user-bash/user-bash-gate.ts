import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../../../shared/remote-runtime/cli-agent-caller-capability'
import type { RpcContext } from '../../../core'
import { isAgentRpcCaller } from '../../../callers/rpc-caller-identity'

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

/** Fail-closed desktop IPC gate: requires a live full-trust app window's main frame. */
export function assertFullTrustDesktopIpcSender<
  TSender extends DesktopIpcSenderLike = DesktopIpcSenderLike
>(
  event: DesktopIpcEventLike<TSender> | null | undefined,
  method: unknown,
  lookup: DesktopIpcTrustLookup<TSender>
): void {
  if (!isHumanOnlyRpcMethod(method)) {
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
      `Method '${method}' requires a live desktop host window main frame`
    )
  }
  const ownerWindow = lookup.fromWebContents(sender)
  if (!ownerWindow || ownerWindow.webContents !== sender) {
    throw new HumanOnlyRpcForbiddenError(`Method '${method}' requires a BrowserWindow main frame`)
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
      `Method '${method}' requires a registered full-trust desktop window`
    )
  }
}

/** Remote window calls must also refuse teammate-view selectors for human-only methods. */
export function assertFullTrustRemoteIpcCall<
  TSender extends DesktopIpcSenderLike = DesktopIpcSenderLike
>(
  event: DesktopIpcEventLike<TSender> | null | undefined,
  method: unknown,
  isTeammateView: boolean,
  lookup: DesktopIpcTrustLookup<TSender>
): void {
  assertFullTrustDesktopIpcSender(event, method, lookup)
  if (isHumanOnlyRpcMethod(method) && isTeammateView) {
    throw new HumanOnlyRpcForbiddenError(`Method '${method}' is not available in a teammate view`)
  }
}

export type HumanDesktopRpcGateContext = Pick<
  RpcContext,
  | 'caller'
  | 'callerScope'
  | 'plugin'
  | 'orchestrationCaller'
  | 'clientKind'
  | 'pairedDeviceId'
  | 'pairedDeviceParentId'
  | 'clientCapabilities'
>

/** Fail-closed RPC gate: admits only local desktop UI or a non-agent runtime-paired desktop UI. */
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
  if (ctx.clientKind !== 'runtime') {
    throw new HumanOnlyRpcForbiddenError('Human-only shell methods require a desktop UI client')
  }
  if (ctx.pairedDeviceParentId !== undefined) {
    throw new HumanOnlyRpcForbiddenError('Delegated devices cannot invoke human-only shell methods')
  }
  const caller = ctx.caller
  if (!caller || typeof caller !== 'object') {
    throw new HumanOnlyRpcForbiddenError('Caller identity is required for human-only shell methods')
  }
  if (isAgentRpcCaller(caller)) {
    throw new HumanOnlyRpcForbiddenError(
      'Agent and CLI callers cannot invoke human-only shell methods'
    )
  }
  if (caller.kind === 'desktop') {
    if (ctx.pairedDeviceId !== undefined) {
      throw new HumanOnlyRpcForbiddenError('Desktop caller cannot carry a paired device identity')
    }
    if (ctx.callerScope !== undefined && ctx.callerScope.kind !== 'owner') {
      throw new HumanOnlyRpcForbiddenError('Desktop caller scope must be owner')
    }
    return
  }
  if (caller.kind === 'paired-device') {
    const deviceId = typeof caller.deviceId === 'string' ? caller.deviceId.trim() : ''
    if (!deviceId || ('agent' in caller && caller.agent !== undefined)) {
      throw new HumanOnlyRpcForbiddenError('Paired caller must be a verified non-agent device')
    }
    if (ctx.pairedDeviceId !== undefined && ctx.pairedDeviceId.trim() !== deviceId) {
      throw new HumanOnlyRpcForbiddenError('Paired device identity mismatch')
    }
    if (ctx.callerScope?.kind !== 'runtime-paired') {
      throw new HumanOnlyRpcForbiddenError(
        'Paired caller requires a runtime-paired desktop scope for human-only shell methods'
      )
    }
    return
  }
  throw new HumanOnlyRpcForbiddenError('Unrecognized caller identity for human-only shell methods')
}
