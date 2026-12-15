/* oxlint-disable typescript/consistent-type-assertions -- SAFETY: test doubles supply only the fields the code under test reads. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  decodeTerminalStreamFrame,
  encodeTerminalStreamJson,
  TerminalStreamOpcode,
  type TerminalStreamFrame
} from '../../../shared/terminal/stream/terminal-stream-protocol'
import type { RuntimeNotifier } from '../../runtime/client/events/runtime-notifier-contract'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import type { RpcResponse } from '../../runtime/rpc/core'
import { SESSION_TAB_LIST_METHOD } from '../../runtime/rpc/methods/session-tabs/session-tab-list-method'
import { TERMINAL_QUERY_METHODS } from '../../runtime/rpc/methods/terminal/terminal-query-methods'
import { TERMINAL_SEND_METHODS } from '../../runtime/rpc/methods/terminal/terminal-send-method'
import { TERMINAL_SUBSCRIBE_METHODS } from '../../runtime/rpc/methods/terminal/terminal-subscribe-method'
import { TERMINAL_MULTIPLEX_METHODS } from '../../runtime/rpc/methods/terminal/terminal-multiplex-method'
import { TERMINAL_WORKSPACE_STOP_METHODS } from '../../runtime/rpc/methods/terminal/terminal-workspace-stop-methods'
import {
  LAYOUT_APPLY_METHODS,
  WORKSPACE_LAYOUT_METHODS
} from '../../runtime/rpc/methods/workspace-layout/workspace-layout'
import {
  PTY_A,
  REPO,
  WORKTREE_ID,
  setupMainOwnedWorkspace
} from '../../runtime/terminal/layout/main-owned-workspace-runtime-fixture'
import { desktopRuntimeDispatchOptions } from '../../ipc/runtime-client/desktop-renderer-runtime-capabilities'
import { launchUserBashPty } from './user-bash-pty-launch'

const methods = [
  SESSION_TAB_LIST_METHOD,
  ...TERMINAL_QUERY_METHODS,
  ...TERMINAL_SEND_METHODS,
  ...TERMINAL_SUBSCRIBE_METHODS,
  ...TERMINAL_MULTIPLEX_METHODS,
  ...TERMINAL_WORKSPACE_STOP_METHODS,
  ...LAYOUT_APPLY_METHODS,
  ...WORKSPACE_LAYOUT_METHODS
]

const phone = {
  caller: { kind: 'paired-device', deviceId: 'phone' },
  clientKind: 'mobile',
  pairedDeviceId: 'phone',
  connectionId: 'phone-connection'
} as const
const worktree = `id:${WORKTREE_ID}`
const request = (method: string, params: unknown) => ({
  id: method,
  authToken: 'test',
  method,
  params
})

async function startWithPendingReveal() {
  const fixture = await setupMainOwnedWorkspace()
  const { runtime, bindPane, stopped } = fixture
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolve the fixture's synthetic repository without Git.
  const workspaceLookup = runtime as unknown as {
    resolveWorkspaceSelector: () => Promise<{ id: string; repoId: string; path: string }>
  }
  vi.spyOn(workspaceLookup, 'resolveWorkspaceSelector').mockResolvedValue({
    id: WORKTREE_ID,
    repoId: REPO.id,
    path: REPO.path
  })
  vi.spyOn(runtime, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
    id: WORKTREE_ID,
    path: REPO.path,
    connectionId: null,
    repo: null,
    folderWorkspace: null
  })
  runtime.setPtyController({
    spawn: async ({ sessionId, tabId, leafId }) => {
      const id = sessionId ?? 'ordinary-spawn'
      bindPane(tabId!, leafId!, id)
      return { id }
    },
    write: () => true,
    kill: () => true,
    stopAndWait: async (ptyId) => {
      stopped.push(ptyId)
      await runtime.onPtyExit(ptyId, 0, undefined, { providerExitObserved: true })
      return true
    },
    getForegroundProcess: async () => null
  })
  const revealing = Promise.withResolvers<string>()
  const reveal = Promise.withResolvers<void>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture only needs the reveal relay.
  runtime.setNotifier({
    revealTerminalSession: async (_id, options) => {
      revealing.resolve(options.ptyId)
      await reveal.promise
      return { tabId: options.tabId! }
    }
  } as RuntimeNotifier)
  const started = launchUserBashPty(runtime, { workspaceId: WORKTREE_ID, command: 'echo test' })
  const ptyId = await Promise.race([
    revealing.promise,
    started.then(() => {
      throw new Error('The run completed without a pending desktop reveal')
    })
  ])
  return {
    runtime,
    stopped,
    ptyId,
    handle: fixture.handleOf(ptyId),
    dispatcher: new RpcDispatcher({ runtime, methods }),
    finish: async () => {
      reveal.resolve()
      await started
    }
  }
}

describe.skipIf(process.platform === 'win32')('user bash privacy during desktop reveal', () => {
  let rig: Awaited<ReturnType<typeof startWithPendingReveal>>
  let scratch: string
  beforeEach(async () => {
    scratch = await mkdtemp(join(tmpdir(), 'user-bash-privacy-'))
    setAppEnvironment({
      getPath: () => scratch,
      getAppPath: () => scratch,
      getVersion: () => '0.0.0-test',
      isPackaged: () => false,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    vi.stubEnv('SHELL', '/bin/sh')
    rig = await startWithPendingReveal()
  })
  afterEach(async () => {
    await rig?.finish()
    vi.unstubAllEnvs()
    await rm(scratch, { recursive: true, force: true })
  })

  it('omits the private pane from paired session tabs', async () => {
    expect(
      await rig.dispatcher.dispatch(request('session.tabs.list', { worktree }), phone)
    ).toMatchObject({
      ok: true,
      result: { tabs: [expect.objectContaining({ type: 'terminal', ptyId: PTY_A })] }
    })
  })

  it('publishes only shared tabs in a paired desktop layout', async () => {
    const abort = new AbortController()
    const first = Promise.withResolvers<RpcResponse>()
    const listening = rig.dispatcher.dispatchStreamingObjects(
      request('layout.subscribe', {}),
      first.resolve,
      { ...phone, clientKind: 'runtime', signal: abort.signal }
    )
    try {
      const frame = await first.promise
      expect(frame, JSON.stringify(frame)).toMatchObject({
        ok: true,
        result: {
          type: 'snapshot',
          workspaces: [
            expect.objectContaining({
              layout: expect.objectContaining({
                tabs: [expect.objectContaining({ id: 'tab-1' })]
              })
            })
          ]
        }
      })
    } finally {
      abort.abort()
      await listening
    }
  })

  it('refuses a paired layout close addressed to the private tab', async () => {
    expect(
      await rig.dispatcher.dispatch(
        request('layout.apply', {
          command: { type: 'closeTabs', workspace: WORKTREE_ID, tabIds: [rig.ptyId] }
        }),
        { ...phone, clientKind: 'runtime' }
      )
    ).toMatchObject({ ok: false, error: { code: 'forbidden' } })
    expect(rig.stopped).toEqual([])
  })

  it('paginates only visible terminals even with previews requested', async () => {
    const reply = await rig.dispatcher.dispatch(
      request('terminal.list', { worktree, limit: 1, includePreview: true }),
      phone
    )
    expect(reply, JSON.stringify(reply)).toMatchObject({
      ok: true,
      result: {
        totalCount: 1,
        truncated: false,
        terminals: [expect.objectContaining({ ptyId: PTY_A })]
      }
    })
  })

  it.each([
    ['terminal.show', {}],
    ['terminal.read', {}],
    ['terminal.send', { text: 'hello' }]
  ])('refuses a phone on %s', async (method, params) => {
    expect(
      await rig.dispatcher.dispatch(request(method, { ...params, terminal: rig.handle }), phone)
    ).toMatchObject({ ok: false, error: { code: 'forbidden' } })
  })

  it('admits local desktop reads of its private terminal', async () => {
    const method = 'terminal.read'
    expect(
      await rig.dispatcher.dispatch(
        request(method, { terminal: rig.handle }),
        desktopRuntimeDispatchOptions('desktop-renderer:42:1', new AbortController().signal, method)
      )
    ).toMatchObject({ ok: true })
  })

  it('refuses a dedicated output subscription before sending replay', async () => {
    const frames: RpcResponse[] = []
    const abort = new AbortController()
    const listening = rig.dispatcher.dispatchStreamingObjects(
      request('terminal.subscribe', { terminal: rig.handle }),
      (reply) => {
        frames.push(reply)
        abort.abort()
      },
      { ...phone, signal: abort.signal }
    )
    await listening
    expect(frames).toEqual([
      expect.objectContaining({ ok: false, error: expect.objectContaining({ code: 'forbidden' }) })
    ])
  })

  it('refuses the multiplex slot before installing its input handler or sending output', async () => {
    const handlers = new Map<number, (frame: TerminalStreamFrame) => void>()
    const ready = Promise.withResolvers<void>()
    const result = Promise.withResolvers<RpcResponse>()
    const frames: (TerminalStreamFrame | null)[] = []
    const listening = rig.dispatcher.dispatchStreamingObjects(
      request('terminal.multiplex', {}),
      (reply) => {
        if (reply.ok && (reply.result as { type: string }).type === 'ready') {
          ready.resolve()
        } else {
          result.resolve(reply)
        }
      },
      {
        ...phone,
        sendBinary: (bytes) => {
          frames.push(decodeTerminalStreamFrame(bytes))
          return true
        },
        registerBinaryStreamHandler: (id, handler) => {
          handlers.set(id, handler)
          return () => {
            handlers.delete(id)
          }
        }
      }
    )
    try {
      await ready.promise
      handlers.get(0)!({
        opcode: TerminalStreamOpcode.Subscribe,
        streamId: 0,
        seq: 0,
        payload: encodeTerminalStreamJson({ terminal: rig.handle, streamId: 1 })
      })
      expect(await result.promise).toMatchObject({
        ok: true,
        result: { type: 'error', streamId: 1, message: 'forbidden' }
      })
      expect(handlers.has(1)).toBe(false)
      expect(frames.map((frame) => frame?.opcode)).toEqual([TerminalStreamOpcode.Error])
    } finally {
      rig.runtime.cleanupSubscription(`terminal-multiplex:${phone.connectionId}`)
      await listening
    }
  })

  it.each([
    ['terminal.stop', {}],
    ['terminal.closeAll', {}]
  ])('keeps a private run out of the phone %s sweep', async (method, params) => {
    const reply = await rig.dispatcher.dispatch(request(method, { worktree, ...params }), phone)
    expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true })
    expect(rig.stopped).toContain(PTY_A)
    expect(rig.stopped).not.toContain(rig.ptyId)
  })

  it('stops a private run in the local desktop terminal.stop sweep', async () => {
    const reply = await rig.dispatcher.dispatch(
      request('terminal.stop', { worktree }),
      desktopRuntimeDispatchOptions(
        'desktop-renderer:42:1',
        new AbortController().signal,
        'terminal.stop'
      )
    )
    expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true })
    expect(rig.stopped).toContain(PTY_A)
    expect(rig.stopped).toContain(rig.ptyId)
  })

  it('stops a private run in the local desktop close-all sweep', async () => {
    const reply = await rig.dispatcher.dispatch(
      request('terminal.closeAll', { worktree }),
      desktopRuntimeDispatchOptions(
        'desktop-renderer:42:1',
        new AbortController().signal,
        'terminal.closeAll'
      )
    )
    expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true })
    expect(rig.stopped).toContain(PTY_A)
    expect(rig.stopped).toContain(rig.ptyId)
  })
})
