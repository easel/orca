/* oxlint-disable typescript/consistent-type-assertions -- SAFETY: test doubles supply only the fields the code under test reads. */
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'
import { createOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../../../shared/remote-runtime/cli-agent-caller-capability'
import { RUNTIME_RPC_CALL_IN_PARTS_METHOD } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import { desktopRuntimeDispatchOptions } from '../../../../../ipc/runtime-client/desktop-renderer-runtime-capabilities'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER,
  type RpcCallerIdentity
} from '../../../callers/rpc-caller-identity'
import { OWNER_RPC_CALLER_SCOPE, type RpcCallerScope } from '../../../callers/rpc-caller-scope'
import { defineMethod, type RpcResponse } from '../../../core'
import { RpcDispatcher } from '../../../dispatcher'
import { rpcContextFromTransport } from '../../../dispatch/dispatcher-stream-options'
import { mapRuntimeError } from '../../../responses/rpc-response'
import { MOBILE_RPC_METHOD_ALLOWLIST } from '../../../server/runtime-rpc-mobile-method-allowlist'
import {
  assertFullTrustDesktopIpcSender,
  assertFullTrustRemoteIpcCall,
  HUMAN_ONLY_RPC_METHODS,
  HumanOnlyRpcForbiddenError,
  requireHumanDesktopRpcCaller,
  resolveTargetedHumanOnlyRpcMethod,
  type DesktopIpcEventLike,
  type DesktopIpcSenderLike,
  type DesktopIpcTrustLookup,
  type HumanDesktopRpcGateContext,
  type RegisteredAppWindowLike
} from './user-bash-gate'

const ipcState = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  windowsBySender: new Map<unknown, unknown>()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      ipcState.handlers.set(channel, handler)
    },
    removeHandler: (channel: string) => {
      ipcState.handlers.delete(channel)
    },
    on: () => {},
    removeAllListeners: () => {}
  },
  BrowserWindow: {
    fromWebContents: (sender: unknown) => ipcState.windowsBySender.get(sender) ?? null,
    getFocusedWindow: () => null
  }
}))

const { registerAppWindow } = await import('../../../../../window/app-window-registry')
const { registerRuntimeEnvironmentPassiveHandlers } =
  await import('../../../../../ipc/runtime-environments/connectivity/runtime-environment-connectivity-handlers')
const { registerRuntimeEnvironmentSubscriptionHandlers } =
  await import('../../../../../ipc/runtime-environments/subscriptions/runtime-environment-subscription-handlers')

const VALID_DESKTOP_CTX: HumanDesktopRpcGateContext = {
  caller: DESKTOP_RPC_CALLER,
  clientKind: 'runtime',
  clientId: 'desktop-renderer',
  connectionId: 'desktop-renderer:42:1'
}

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
      fromWebContents: () => ownerWindow,
      windowOfSender: () => registered
    }
  }
}

function makeFakeBrowserWindow(id: number, kind?: 'main' | 'dashboard' | 'space') {
  const mainFrame = { id: `frame-${id}` }
  const webContents = Object.assign(new EventEmitter(), {
    id,
    mainFrame,
    isDestroyed: () => false,
    getType: () => 'window',
    send: vi.fn()
  })
  const win = Object.assign(new EventEmitter(), {
    webContents,
    isDestroyed: () => false
  })
  ipcState.windowsBySender.set(webContents, win)
  if (kind) {
    registerAppWindow(win as never, { kind, restore: 'none', windowKey: `${kind}-${id}` })
  }
  return {
    event: { sender: webContents, senderFrame: mainFrame },
    cleanup: () => {
      win.emit('closed')
      ipcState.windowsBySender.delete(webContents)
    }
  }
}

describe('assertFullTrustDesktopIpcSender & staged unwrapping', () => {
  it.each(['main', 'workspace', 'project', 'bot', 'tab'])(
    'admits registered full-trust %s window for human-only methods',
    (kind) => {
      const { event, lookup } = makeIpcFixture({ registered: { kind, trust: 'full' } })
      for (const method of HUMAN_ONLY_RPC_METHODS) {
        expect(() => assertFullTrustDesktopIpcSender(event, { method }, lookup)).not.toThrow()
      }
    }
  )

  it('ignores non-human-only methods (direct and wrapped)', () => {
    const { event, lookup } = makeIpcFixture({ registered: null })
    expect(() =>
      assertFullTrustDesktopIpcSender(event, { method: 'agentSession.send' }, lookup)
    ).not.toThrow()
    expect(() =>
      assertFullTrustDesktopIpcSender(
        event,
        { method: RUNTIME_RPC_CALL_IN_PARTS_METHOD, params: { method: 'agentSession.send' } },
        lookup
      )
    ).not.toThrow()
  })

  it('unwraps rpc.callInParts (single, nested, and excessive depth fail-closed)', () => {
    expect(
      resolveTargetedHumanOnlyRpcMethod(RUNTIME_RPC_CALL_IN_PARTS_METHOD, {
        method: 'agentSession.startUserBash'
      })
    ).toBe('agentSession.startUserBash')
    expect(
      resolveTargetedHumanOnlyRpcMethod(RUNTIME_RPC_CALL_IN_PARTS_METHOD, {
        method: RUNTIME_RPC_CALL_IN_PARTS_METHOD,
        params: { method: 'agentSession.excludeUserBash' }
      })
    ).toBe('agentSession.excludeUserBash')
    const deep = {
      method: RUNTIME_RPC_CALL_IN_PARTS_METHOD,
      params: {
        method: RUNTIME_RPC_CALL_IN_PARTS_METHOD,
        params: {
          method: RUNTIME_RPC_CALL_IN_PARTS_METHOD,
          params: { method: RUNTIME_RPC_CALL_IN_PARTS_METHOD, params: { method: 'status.get' } }
        }
      }
    }
    expect(resolveTargetedHumanOnlyRpcMethod(RUNTIME_RPC_CALL_IN_PARTS_METHOD, deep)).toBe(
      RUNTIME_RPC_CALL_IN_PARTS_METHOD
    )
  })

  it.each<[string, Parameters<typeof makeIpcFixture>[0]]>([
    ['companion dashboard window', { registered: { kind: 'dashboard', trust: 'companion' } }],
    ['companion space window', { registered: { kind: 'space', trust: 'companion' } }],
    ['unregistered window (fail closed)', { registered: null }],
    ['guest webview sender', { senderType: 'webview' }],
    ['subframe sender', { subframe: true }],
    ['null senderFrame', { nullFrame: true }],
    ['destroyed sender', { destroyed: true }],
    ['BrowserWindow owner mismatch', { ownerMatches: false }],
    ['spoofed full trust on companion kind', { registered: { kind: 'dashboard', trust: 'full' } }],
    ['spoofed webContentsId mismatch', { registered: { webContentsId: 999 } }],
    ['spoofed window.webContents mismatch', { registered: { window: { webContents: {} } } }]
  ])('refuses %s (direct and wrapped in rpc.callInParts)', (_label, fixtureOpts) => {
    const { event, lookup } = makeIpcFixture(fixtureOpts)
    for (const method of HUMAN_ONLY_RPC_METHODS) {
      expect(() => assertFullTrustDesktopIpcSender(event, { method }, lookup)).toThrow(
        HumanOnlyRpcForbiddenError
      )
      expect(() =>
        assertFullTrustDesktopIpcSender(
          event,
          { method: RUNTIME_RPC_CALL_IN_PARTS_METHOD, params: { method } },
          lookup
        )
      ).toThrow(HumanOnlyRpcForbiddenError)
    }
  })

  it('refuses teammate-view remote IPC calls even from a full-trust window', () => {
    const { event, lookup } = makeIpcFixture()
    for (const method of HUMAN_ONLY_RPC_METHODS) {
      expect(() => assertFullTrustRemoteIpcCall(event, { method }, true, lookup)).toThrow(
        HumanOnlyRpcForbiddenError
      )
      expect(() =>
        assertFullTrustRemoteIpcCall(
          event,
          { method: RUNTIME_RPC_CALL_IN_PARTS_METHOD, params: { method } },
          true,
          lookup
        )
      ).toThrow(HumanOnlyRpcForbiddenError)
    }
  })
})

describe('requireHumanDesktopRpcCaller (positive local desktop proof only)', () => {
  it('admits only proven local desktop-window IPC calls', () => {
    expect(() => requireHumanDesktopRpcCaller(VALID_DESKTOP_CTX)).not.toThrow()
    expect(() =>
      requireHumanDesktopRpcCaller({ ...VALID_DESKTOP_CTX, callerScope: OWNER_RPC_CALLER_SCOPE })
    ).not.toThrow()
  })

  const runtimePaired: RpcCallerScope = { kind: 'runtime-paired', grants: [] }
  const botShare: RpcCallerScope = { kind: 'bot-share', botId: 'bot-1', accountId: 'acct-1' }

  it.each<[string, HumanDesktopRpcGateContext]>([
    ['local CLI caller', { caller: LOCAL_CLI_RPC_CALLER, clientKind: undefined }],
    [
      'local CLI caller spoofing desktop clientId/connectionId',
      {
        ...VALID_DESKTOP_CTX,
        caller: LOCAL_CLI_RPC_CALLER,
        callerScope: OWNER_RPC_CALLER_SCOPE
      }
    ],
    [
      'unmarked paired agent (no agent marker, no CLI capability)',
      {
        caller: { kind: 'paired-device', deviceId: 'unmarked-agent-1' },
        pairedDeviceId: 'unmarked-agent-1',
        callerScope: runtimePaired,
        clientKind: 'runtime'
      }
    ],
    [
      'paired agent CLI caller',
      {
        caller: { kind: 'paired-device', deviceId: 'd1', agent: true },
        pairedDeviceId: 'd1',
        callerScope: runtimePaired,
        clientKind: 'runtime',
        clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY]
      }
    ],
    [
      'browser-scoped runtime pairing',
      {
        caller: { kind: 'paired-device', deviceId: 'browser-1' },
        pairedDeviceId: 'browser-1',
        callerScope: { kind: 'runtime-paired', grants: [], browser: true },
        clientKind: 'runtime'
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
      'bot-share teammate',
      {
        caller: { kind: 'paired-device', deviceId: 'tm-1' },
        pairedDeviceId: 'tm-1',
        callerScope: { ...botShare, workspaceTier: true },
        clientKind: 'runtime'
      }
    ],
    [
      'orchestration caller on desktop transport',
      (() => {
        const sessionId = createOrcaSessionId(() => '00000000-0000-4000-8000-000000000001')
        return {
          ...VALID_DESKTOP_CTX,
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
    ['plugin caller', { ...VALID_DESKTOP_CTX, plugin: { key: 'plugin-1', name: 'Plugin One' } }],
    [
      'desktop browser-automation bridge (no clientId/connectionId/clientKind)',
      { caller: DESKTOP_RPC_CALLER }
    ],
    [
      'desktop caller with non-renderer connectionId (e.g. teammate view)',
      { ...VALID_DESKTOP_CTX, connectionId: 'owner-view:person:bot-1:acct-1' }
    ],
    ['desktop caller with pairedDeviceId', { ...VALID_DESKTOP_CTX, pairedDeviceId: 'd1' }],
    ['desktop caller with bot-share scope', { ...VALID_DESKTOP_CTX, callerScope: botShare }],
    ['missing caller identity', { ...VALID_DESKTOP_CTX, caller: undefined }],
    [
      'spoofed unknown caller kind',
      { ...VALID_DESKTOP_CTX, caller: { kind: 'admin' } as unknown as RpcCallerIdentity }
    ]
  ])('refuses %s', (_label, ctx) => {
    expect(() => requireHumanDesktopRpcCaller(ctx)).toThrow(HumanOnlyRpcForbiddenError)
  })

  it('keeps human-only methods out of MOBILE_RPC_METHOD_ALLOWLIST', () => {
    for (const method of HUMAN_ONLY_RPC_METHODS) {
      expect(MOBILE_RPC_METHOD_ALLOWLIST.has(method)).toBe(false)
    }
  })
})

describe('transport-level refusal regressions', () => {
  const cleanups: (() => void)[] = []
  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.()
    }
    ipcState.handlers.clear()
  })

  it('refuses runtimeEnvironments:call for companion/unregistered windows and teammate views on staged rpc.callInParts', async () => {
    registerRuntimeEnvironmentPassiveHandlers(() => '/tmp/unused-orca-user-data')
    const callHandler = ipcState.handlers.get('runtimeEnvironments:call')!
    const companion = makeFakeBrowserWindow(101, 'dashboard')
    const unregistered = makeFakeBrowserWindow(102)
    const full = makeFakeBrowserWindow(103, 'main')
    cleanups.push(companion.cleanup, unregistered.cleanup, full.cleanup)

    const stagedStart = {
      selector: 'env-remote',
      method: RUNTIME_RPC_CALL_IN_PARTS_METHOD,
      params: { method: 'agentSession.startUserBash', params: { sessionId: 's1', command: 'id' } }
    }
    await expect(callHandler(companion.event, stagedStart)).rejects.toThrow(
      HumanOnlyRpcForbiddenError
    )
    await expect(callHandler(unregistered.event, stagedStart)).rejects.toThrow(
      HumanOnlyRpcForbiddenError
    )
    await expect(
      callHandler(full.event, { ...stagedStart, selector: 'teammate-view:person:bot-1:acct-1' })
    ).rejects.toThrow(HumanOnlyRpcForbiddenError)
  })

  it('refuses runtimeEnvironments:subscribe for companion/unregistered windows and teammate views (direct and staged)', () => {
    registerRuntimeEnvironmentSubscriptionHandlers({
      getUserDataPath: () => '/tmp/unused-orca-user-data',
      remoteRuntimeSubscriptions: new Map(),
      pendingSubscriptions: new Map(),
      recordLayoutFrame: () => {}
    })
    const subscribeHandler = ipcState.handlers.get('runtimeEnvironments:subscribe')!
    const companion = makeFakeBrowserWindow(201, 'space')
    const unregistered = makeFakeBrowserWindow(202)
    const full = makeFakeBrowserWindow(203, 'main')
    cleanups.push(companion.cleanup, unregistered.cleanup, full.cleanup)

    const directStart = {
      selector: 'env-remote',
      method: 'agentSession.startUserBash',
      params: { sessionId: 's1', command: 'id' }
    }
    const stagedStart = {
      selector: 'env-remote',
      method: RUNTIME_RPC_CALL_IN_PARTS_METHOD,
      params: { method: 'agentSession.startUserBash', params: { sessionId: 's1', command: 'id' } }
    }
    expect(() => subscribeHandler(companion.event, directStart)).toThrow(HumanOnlyRpcForbiddenError)
    expect(() => subscribeHandler(companion.event, stagedStart)).toThrow(HumanOnlyRpcForbiddenError)
    expect(() => subscribeHandler(unregistered.event, directStart)).toThrow(
      HumanOnlyRpcForbiddenError
    )
    expect(() =>
      subscribeHandler(full.event, {
        ...directStart,
        selector: 'teammate-view:person:bot-1:acct-1'
      })
    ).toThrow(HumanOnlyRpcForbiddenError)
  })

  it('refuses unmarked paired agent, channel-replaced capabilities, and browser-scoped pairing through RpcDispatcher unary & streaming dispatch', async () => {
    let executed = 0
    const dispatcher = new RpcDispatcher({
      runtime: { getRuntimeId: () => 'rt-1' } as never,
      methods: [
        defineMethod({
          name: 'agentSession.startUserBash',
          permission: 'workspace',
          share: 'not-shared',
          params: z.object({}).strict(),
          handler: async (_params, ctx) => {
            requireHumanDesktopRpcCaller(ctx)
            executed += 1
            return { admitted: true }
          }
        })
      ]
    })
    const req = {
      id: 'req-1',
      authToken: 'tok',
      method: 'agentSession.startUserBash',
      params: {}
    }

    // Unmarked agent on paired transport (no CLI_AGENT_CALLER_CLIENT_CAPABILITY, channel capabilities = []).
    const unmarkedPairedOpts = {
      pairedDeviceId: 'dev-unmarked-agent',
      clientKind: 'runtime' as const,
      callerScope: { kind: 'runtime-paired' as const, grants: [] },
      clientCapabilities: []
    }
    const browserPairedOpts = {
      pairedDeviceId: 'dev-browser',
      clientKind: 'runtime' as const,
      callerScope: { kind: 'runtime-paired' as const, grants: [], browser: true as const },
      clientCapabilities: []
    }

    for (const opts of [unmarkedPairedOpts, browserPairedOpts]) {
      expect(await dispatcher.dispatch(req, opts)).toMatchObject({
        ok: false,
        error: { code: 'forbidden' }
      })
      const streamed: RpcResponse[] = []
      await dispatcher.dispatchStreamingObjects(req, (res) => streamed.push(res), opts)
      expect(streamed).toEqual([
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: 'forbidden' })
        })
      ])
    }
    expect(executed).toBe(0)

    // Default unstamped local CLI transport is refused and mapped to forbidden.
    const cliCtx = rpcContextFromTransport(
      { getRuntimeId: () => 'rt-1' } as never,
      req,
      undefined,
      undefined
    )
    expect(() => requireHumanDesktopRpcCaller(cliCtx)).toThrow(HumanOnlyRpcForbiddenError)
    expect(
      mapRuntimeError('req-1', { runtimeId: 'rt-1' }, new HumanOnlyRpcForbiddenError('nope'))
    ).toMatchObject({ ok: false, error: { code: 'forbidden' } })

    // Positive control: proven local desktop IPC dispatch succeeds.
    const desktopOpts = desktopRuntimeDispatchOptions(
      'desktop-renderer:42:1',
      new AbortController().signal,
      req.method
    )
    expect(await dispatcher.dispatch(req, desktopOpts)).toMatchObject({
      ok: true,
      result: { admitted: true }
    })
    expect(executed).toBe(1)
  })
})
