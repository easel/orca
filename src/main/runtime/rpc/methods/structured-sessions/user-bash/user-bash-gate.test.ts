import { describe, expect, it } from 'vitest'
import { createOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../../../shared/remote-runtime/cli-agent-caller-capability'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER,
  type RpcCallerIdentity
} from '../../../callers/rpc-caller-identity'
import { OWNER_RPC_CALLER_SCOPE, type RpcCallerScope } from '../../../callers/rpc-caller-scope'
import { rpcContextFromTransport } from '../../../dispatch/dispatcher-stream-options'
import { mapRuntimeError } from '../../../responses/rpc-response'
import { MOBILE_RPC_METHOD_ALLOWLIST } from '../../../server/runtime-rpc-mobile-method-allowlist'
import {
  assertFullTrustDesktopIpcSender,
  assertFullTrustRemoteIpcCall,
  HUMAN_ONLY_RPC_METHODS,
  HumanOnlyRpcForbiddenError,
  requireHumanDesktopRpcCaller,
  type DesktopIpcEventLike,
  type DesktopIpcSenderLike,
  type DesktopIpcTrustLookup,
  type HumanDesktopRpcGateContext,
  type RegisteredAppWindowLike
} from './user-bash-gate'

function makeIpcFixture(
  overrides: {
    senderId?: number
    destroyed?: boolean
    senderType?: string
    subframe?: boolean
    nullFrame?: boolean
    ownerMatches?: boolean
    registered?: Partial<RegisteredAppWindowLike> | null
  } = {}
): { event: DesktopIpcEventLike; lookup: DesktopIpcTrustLookup } {
  const mainFrame = { id: 'main-frame' }
  const sender: DesktopIpcSenderLike = {
    id: overrides.senderId ?? 42,
    isDestroyed: () => overrides.destroyed === true,
    getType: () => overrides.senderType ?? 'window',
    mainFrame
  }
  const ownerWindow =
    overrides.ownerMatches === false ? { webContents: { other: true } } : { webContents: sender }
  const registered: RegisteredAppWindowLike | undefined =
    overrides.registered === null
      ? undefined
      : {
          kind: 'main',
          trust: 'full',
          webContentsId: sender.id,
          window: { webContents: sender },
          ...overrides.registered
        }
  return {
    event: {
      sender,
      senderFrame: overrides.nullFrame ? null : overrides.subframe ? { id: 'subframe' } : mainFrame
    },
    lookup: {
      fromWebContents: () =>
        overrides.ownerMatches === false ? ownerWindow : { webContents: sender },
      windowOfSender: () => registered
    }
  }
}

describe('assertFullTrustDesktopIpcSender', () => {
  it.each(['main', 'workspace', 'project', 'bot', 'tab'])(
    'admits registered full-trust %s window for human-only methods',
    (kind) => {
      const { event, lookup } = makeIpcFixture({ registered: { kind, trust: 'full' } })
      for (const method of HUMAN_ONLY_RPC_METHODS) {
        expect(() => assertFullTrustDesktopIpcSender(event, method, lookup)).not.toThrow()
      }
    }
  )

  it('ignores non-human-only methods', () => {
    const { event, lookup } = makeIpcFixture({ registered: null })
    expect(() => assertFullTrustDesktopIpcSender(event, 'agentSession.send', lookup)).not.toThrow()
  })

  it.each<[string, Parameters<typeof makeIpcFixture>[0]]>([
    ['companion dashboard window', { registered: { kind: 'dashboard', trust: 'companion' } }],
    ['companion space window', { registered: { kind: 'space', trust: 'companion' } }],
    ['unregistered window (fail closed, not fail open)', { registered: null }],
    ['guest webview sender', { senderType: 'webview' }],
    ['subframe sender', { subframe: true }],
    ['null senderFrame', { nullFrame: true }],
    ['destroyed sender', { destroyed: true }],
    ['BrowserWindow owner mismatch', { ownerMatches: false }],
    ['spoofed full trust on companion kind', { registered: { kind: 'dashboard', trust: 'full' } }],
    ['spoofed webContentsId mismatch', { registered: { webContentsId: 999 } }],
    ['spoofed window.webContents mismatch', { registered: { window: { webContents: {} } } }]
  ])('refuses %s', (_label, fixtureOpts) => {
    const { event, lookup } = makeIpcFixture(fixtureOpts)
    for (const method of HUMAN_ONLY_RPC_METHODS) {
      expect(() => assertFullTrustDesktopIpcSender(event, method, lookup)).toThrow(
        HumanOnlyRpcForbiddenError
      )
    }
  })

  it('refuses missing event', () => {
    const { lookup } = makeIpcFixture()
    expect(() =>
      assertFullTrustDesktopIpcSender(undefined, 'agentSession.startUserBash', lookup)
    ).toThrow(HumanOnlyRpcForbiddenError)
  })

  it('refuses teammate-view remote IPC calls even from a full-trust window', () => {
    const { event, lookup } = makeIpcFixture()
    for (const method of HUMAN_ONLY_RPC_METHODS) {
      expect(() => assertFullTrustRemoteIpcCall(event, method, true, lookup)).toThrow(
        HumanOnlyRpcForbiddenError
      )
      expect(() => assertFullTrustRemoteIpcCall(event, method, false, lookup)).not.toThrow()
    }
    expect(() =>
      assertFullTrustRemoteIpcCall(event, 'agentSession.send', true, lookup)
    ).not.toThrow()
  })
})

describe('requireHumanDesktopRpcCaller', () => {
  it('admits local desktop UI and non-agent runtime-paired desktop UI', () => {
    expect(() =>
      requireHumanDesktopRpcCaller({ caller: DESKTOP_RPC_CALLER, clientKind: 'runtime' })
    ).not.toThrow()
    expect(() =>
      requireHumanDesktopRpcCaller({
        caller: DESKTOP_RPC_CALLER,
        callerScope: OWNER_RPC_CALLER_SCOPE,
        clientKind: 'runtime'
      })
    ).not.toThrow()
    expect(() =>
      requireHumanDesktopRpcCaller({
        caller: { kind: 'paired-device', deviceId: 'desktop-2' },
        pairedDeviceId: 'desktop-2',
        callerScope: { kind: 'runtime-paired', grants: [] },
        clientKind: 'runtime'
      })
    ).not.toThrow()
  })

  const runtimePaired: RpcCallerScope = { kind: 'runtime-paired', grants: [] }
  const botShare: RpcCallerScope = { kind: 'bot-share', botId: 'bot-1', accountId: 'acct-1' }

  it.each<[string, HumanDesktopRpcGateContext]>([
    ['local CLI caller', { caller: LOCAL_CLI_RPC_CALLER, clientKind: undefined }],
    [
      'local CLI caller claiming runtime clientKind',
      { caller: LOCAL_CLI_RPC_CALLER, callerScope: OWNER_RPC_CALLER_SCOPE, clientKind: 'runtime' }
    ],
    [
      'paired agent CLI caller',
      {
        caller: { kind: 'paired-device', deviceId: 'd1', agent: true },
        pairedDeviceId: 'd1',
        callerScope: runtimePaired,
        clientKind: 'runtime'
      }
    ],
    [
      'paired caller with CLI agent capability',
      {
        caller: { kind: 'paired-device', deviceId: 'd1' },
        pairedDeviceId: 'd1',
        callerScope: runtimePaired,
        clientKind: 'runtime',
        clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY]
      }
    ],
    [
      'mobile caller',
      {
        caller: { kind: 'paired-device', deviceId: 'phone-1' },
        pairedDeviceId: 'phone-1',
        callerScope: { kind: 'mobile' },
        clientKind: 'mobile'
      }
    ],
    [
      'delegated mobile caller',
      {
        caller: { kind: 'paired-device', deviceId: 'phone-2' },
        pairedDeviceId: 'phone-2',
        pairedDeviceParentId: 'desktop-1',
        callerScope: { kind: 'mobile', delegated: true },
        clientKind: 'mobile'
      }
    ],
    [
      'delegated device spoofing runtime-paired scope',
      {
        caller: { kind: 'paired-device', deviceId: 'phone-2' },
        pairedDeviceId: 'phone-2',
        pairedDeviceParentId: 'desktop-1',
        callerScope: runtimePaired,
        clientKind: 'runtime'
      }
    ],
    [
      'mobile clientKind spoofing runtime-paired scope',
      {
        caller: { kind: 'paired-device', deviceId: 'phone-1' },
        pairedDeviceId: 'phone-1',
        callerScope: runtimePaired,
        clientKind: 'mobile'
      }
    ],
    [
      'bot-share chats-only teammate',
      {
        caller: { kind: 'paired-device', deviceId: 'tm-1' },
        pairedDeviceId: 'tm-1',
        callerScope: botShare,
        clientKind: 'runtime'
      }
    ],
    [
      'bot-share workspace-tier teammate',
      {
        caller: { kind: 'paired-device', deviceId: 'tm-2' },
        pairedDeviceId: 'tm-2',
        callerScope: { ...botShare, workspaceTier: true, viewedBy: 'owner', viewsOwnerList: true },
        clientKind: 'runtime'
      }
    ],
    [
      'orchestration caller on desktop transport',
      (() => {
        const sessionId = createOrcaSessionId(() => '00000000-0000-4000-8000-000000000001')
        return {
          caller: DESKTOP_RPC_CALLER,
          clientKind: 'runtime',
          orchestrationCaller: {
            address: `orca_session_id:${sessionId}`,
            terminalHandle: null,
            paneKey: null,
            orcaSessionId: sessionId,
            sessionId,
            workspaceId: 'ws-1'
          }
        }
      })()
    ],
    [
      'plugin caller',
      {
        caller: DESKTOP_RPC_CALLER,
        clientKind: 'runtime',
        plugin: { key: 'plugin-1', name: 'Plugin One' }
      }
    ],
    [
      'paired caller missing callerScope',
      { caller: { kind: 'paired-device', deviceId: 'd1' }, clientKind: 'runtime' }
    ],
    [
      'paired caller spoofing owner scope',
      {
        caller: { kind: 'paired-device', deviceId: 'd1' },
        callerScope: OWNER_RPC_CALLER_SCOPE,
        clientKind: 'runtime'
      }
    ],
    ['missing caller identity', { caller: undefined, clientKind: 'runtime' }],
    [
      'spoofed unknown caller kind',
      { caller: { kind: 'admin' } as unknown as RpcCallerIdentity, clientKind: 'runtime' }
    ],
    [
      'empty paired deviceId',
      {
        caller: { kind: 'paired-device', deviceId: '   ' },
        callerScope: runtimePaired,
        clientKind: 'runtime'
      }
    ],
    [
      'mismatched pairedDeviceId vs caller.deviceId',
      {
        caller: { kind: 'paired-device', deviceId: 'd1' },
        pairedDeviceId: 'd2',
        callerScope: runtimePaired,
        clientKind: 'runtime'
      }
    ],
    [
      'desktop caller with pairedDeviceId',
      { caller: DESKTOP_RPC_CALLER, pairedDeviceId: 'd1', clientKind: 'runtime' }
    ],
    ['desktop caller missing clientKind', { caller: DESKTOP_RPC_CALLER, clientKind: undefined }],
    [
      'desktop caller with bot-share scope',
      { caller: DESKTOP_RPC_CALLER, callerScope: botShare, clientKind: 'runtime' }
    ]
  ])('refuses %s', (_label, ctx) => {
    expect(() => requireHumanDesktopRpcCaller(ctx)).toThrow(HumanOnlyRpcForbiddenError)
  })

  it('refuses default unstamped transport context and maps error to forbidden RPC code', () => {
    const cliCtx = rpcContextFromTransport(
      {} as Parameters<typeof rpcContextFromTransport>[0],
      { id: 'req-1', authToken: 't', method: 'agentSession.startUserBash' },
      undefined,
      undefined
    )
    let caught: unknown
    try {
      requireHumanDesktopRpcCaller(cliCtx)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(HumanOnlyRpcForbiddenError)
    expect(mapRuntimeError('req-1', { runtimeId: 'rt-1' }, caught)).toMatchObject({
      ok: false,
      error: { code: 'forbidden' }
    })
  })

  it('keeps human-only methods out of MOBILE_RPC_METHOD_ALLOWLIST', () => {
    for (const method of HUMAN_ONLY_RPC_METHODS) {
      expect(MOBILE_RPC_METHOD_ALLOWLIST.has(method)).toBe(false)
    }
  })
})
