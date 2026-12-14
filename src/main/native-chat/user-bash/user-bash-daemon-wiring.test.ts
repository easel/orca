import '../../daemon/pty-subprocess/testing/mock-descendant-sweep'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DaemonServer } from '../../daemon/server/daemon-server'
import { DaemonClient } from '../../daemon/transport/client/daemon-client'
import { getDaemonSocketPath } from '../../daemon/launch/daemon-spawner'
import { DaemonPtyAdapter } from '../../daemon/providers/adapter/daemon-pty-adapter'
import { LocalPtyProvider } from '../../providers/local-pty/local-pty-provider'
import type { SubprocessHandle } from '../../daemon/sessions/session-subprocess-handle'
import type { TerminalHostOptions } from '../../daemon/terminal-host/terminal-host-options'
import { createDaemonPtyEnvironment } from '../../daemon/pty-subprocess/spawn-environment'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../ipc/pty/provider/registry'
import { createRuntimePtySpawnState } from '../../ipc/pty/runtime/spawn-state'
import { prepareRuntimePtySpawn } from '../../ipc/pty/runtime/spawn-preflight'
import { buildRuntimePtySpawnOptions } from '../../ipc/pty/runtime/spawn-options'
import { spawnPtyFromRuntimeController } from '../../ipc/pty/runtime/spawn'
import { makeRuntimePtySpawnTestDeps } from '../../ipc/pty/runtime/spawn-preflight-test-deps-fixture'
import { createPtyIpcSpawnState } from '../../ipc/pty/ipc/spawn-state'
import { buildPtyIpcSpawnOptions } from '../../ipc/pty/ipc/spawn-options'
import type { PtySpawnIpcArgs, PtySpawnIpcDeps } from '../../ipc/pty/ipc/spawn-types'
import * as terminalProjectEnv from '../../ipc/pty/spawn/terminal-project-env'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import {
  REPO,
  WORKTREE_ID,
  setupMainOwnedWorkspace
} from '../../runtime/terminal/layout/main-owned-workspace-runtime-fixture'
import { TERMINAL_LIFECYCLE_METHODS } from '../../runtime/rpc/methods/terminal/terminal-lifecycle-methods'
import { TerminalCreateParams } from '../../../shared/rpc-contract/terminal/terminal-unary-params'
import { TERMINAL_HANDLERS } from '../../../cli/terminals/terminal'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { HeadlessEmulator } from '../../daemon/emulation/headless-emulator'
import { launchUserBashPty } from './user-bash-pty-launch'

type SpawnSubprocessOpts = Parameters<TerminalHostOptions['spawnSubprocess']>[0]

function createMockSubprocess(immediateExit?: { output?: string; code: number }): SubprocessHandle {
  let notifyExit: ((code: number) => void) | null = null
  const exit = (): void => notifyExit?.(immediateExit?.code ?? 0)
  return {
    pid: 44556,
    getForegroundProcess: () => null,
    write() {},
    resize() {},
    kill: exit,
    terminateOwnedTree: () => 'unavailable' as const,
    forceKill: exit,
    signal() {},
    onData(callback) {
      if (immediateExit?.output) {
        callback(immediateExit.output)
      }
    },
    onExit(callback) {
      notifyExit = callback
      if (immediateExit) {
        callback(immediateExit.code)
      }
    },
    dispose() {}
  }
}

function createDeferredMockSubprocess(): {
  subprocess: SubprocessHandle
  emitData: (data: string) => void
  emitExit: (code: number) => void
} {
  let onDataCb: ((data: string) => void) | null = null
  let onExitCb: ((code: number) => void) | null = null
  return {
    subprocess: {
      pid: 44557,
      getForegroundProcess: () => null,
      write() {},
      resize() {},
      kill() {
        onExitCb?.(0)
      },
      terminateOwnedTree: () => 'unavailable' as const,
      forceKill() {
        onExitCb?.(0)
      },
      signal() {},
      onData(callback) {
        onDataCb = callback
      },
      onExit(callback) {
        onExitCb = callback
      },
      dispose() {}
    },
    emitData: (data) => onDataCb?.(data),
    emitExit: (code) => onExitCb?.(code)
  }
}

const TEST_ONE_SHOT_CAPABILITY = 'test-per-launch-one-shot-capability-token'

describe.skipIf(process.platform === 'win32')('user-bash daemon spawn wiring', () => {
  let dir: string
  let socketPath: string
  let tokenPath: string
  let server: DaemonServer
  let adapter: DaemonPtyAdapter
  let previousProvider: ReturnType<typeof getLocalPtyProvider>
  const capturedSubprocessOpts: SpawnSubprocessOpts[] = []

  beforeEach(async () => {
    capturedSubprocessOpts.length = 0
    dir = mkdtempSync(join(tmpdir(), 'user-bash-wiring-'))
    setAppEnvironment({
      getPath: () => dir,
      getAppPath: () => dir,
      getVersion: () => '0.0.0-test',
      isPackaged: () => false,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    socketPath = getDaemonSocketPath(dir)
    tokenPath = join(dir, 'test.token')
    server = new DaemonServer({
      socketPath,
      tokenPath,
      oneShotIsolationAuthToken: TEST_ONE_SHOT_CAPABILITY,
      spawnSubprocess: (opts) => {
        capturedSubprocessOpts.push(opts)
        return createMockSubprocess()
      },
      hostTerminalLedgerDir: join(dir, 'terminals')
    })
    await server.start()
    adapter = new DaemonPtyAdapter({
      socketPath,
      tokenPath,
      oneShotIsolationAuthToken: TEST_ONE_SHOT_CAPABILITY
    })
    previousProvider = getLocalPtyProvider()
    setLocalPtyProvider(adapter)
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    setLocalPtyProvider(previousProvider)
    adapter.dispose()
    await server.shutdown()
    rmSync(dir, { recursive: true, force: true })
  })

  it('forwards oneShotCommand and isolateEnvironment end-to-end while skipping workspace, project, and hook env injection', async () => {
    const fixture = await setupMainOwnedWorkspace()
    const { runtime } = fixture
    const buildWorkspaceEnvSpy = vi.spyOn(
      runtime as unknown as { buildTerminalWorkspaceEnv: (...args: unknown[]) => unknown },
      'buildTerminalWorkspaceEnv'
    )
    const injectProjectEnvSpy = vi
      .spyOn(terminalProjectEnv, 'injectTerminalProjectEnv')
      .mockResolvedValue()
    const agentHookEnvSpy = vi
      .spyOn(agentHookServer, 'buildPtyEnv')
      .mockReturnValue({ ORCA_AGENT_HOOK_TOKEN: 'leaked-hook-token', ORCA_AGENT_HOOK_PORT: '9999' })

    const deps = {
      ...makeRuntimePtySpawnTestDeps(),
      store: (runtime as unknown as { store: unknown }).store as never
    }
    let capturedSpawnArgs: Record<string, unknown> | undefined
    let capturedPtySpawnOpts: Record<string, unknown> | undefined
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createTerminal exercises only spawn/write/kill/getForegroundProcess.
    runtime.setPtyController({
      spawn: async (args: Record<string, unknown>) => {
        capturedSpawnArgs = args
        const ctx = createRuntimePtySpawnState(deps, args as never)
        await prepareRuntimePtySpawn(ctx)
        await buildRuntimePtySpawnOptions(ctx)
        capturedPtySpawnOpts = ctx.spawnOptions as unknown as Record<string, unknown>
        const spawned = await adapter.spawn(ctx.spawnOptions)
        fixture.bindPane(args.tabId as string, args.leafId as string, spawned.id)
        return spawned
      },
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null
    } as never)
    vi.spyOn(runtime, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
      id: WORKTREE_ID,
      path: dir,
      connectionId: null,
      repo: null,
      folderWorkspace: null
    })

    await runtime.createTerminal(`id:${WORKTREE_ID}`, {
      surfaceOwner: false,
      cwd: dir,
      env: { PATH: '/usr/bin:/bin', HOME: '/tmp/human-home' },
      envToDelete: ['ORCA_AGENT_HOOK_TOKEN', 'ORCA_AGENT_SESSION_ID'],
      oneShotCommand: 'printf ok',
      isolateEnvironment: true
    })

    expect(buildWorkspaceEnvSpy).not.toHaveBeenCalled()
    expect(injectProjectEnvSpy).not.toHaveBeenCalled()
    expect(agentHookEnvSpy).not.toHaveBeenCalled()
    expect(capturedSpawnArgs).toMatchObject({
      oneShotCommand: 'printf ok',
      isolateEnvironment: true
    })
    expect(capturedPtySpawnOpts).toMatchObject({
      oneShotCommand: 'printf ok',
      isolateEnvironment: true,
      historyIsolationEnabled: false
    })

    expect(capturedSubprocessOpts).toHaveLength(1)
    const finalOpts = capturedSubprocessOpts[0]!
    expect(finalOpts.oneShotCommand).toBe('printf ok')
    expect(finalOpts.isolateEnvironment).toBe(true)
    expect(finalOpts.command).toBeUndefined()
    expect(finalOpts.env).toEqual({ PATH: '/usr/bin:/bin', HOME: '/tmp/human-home' })

    const prevHookToken = process.env.ORCA_AGENT_HOOK_TOKEN
    const prevAmbientSecret = process.env.USER_BASH_AMBIENT_SECRET
    process.env.ORCA_AGENT_HOOK_TOKEN = 'ambient-daemon-hook'
    process.env.USER_BASH_AMBIENT_SECRET = 'ambient-secret'
    try {
      const finalEnv = createDaemonPtyEnvironment(finalOpts)
      expect(finalEnv.PATH).toBe('/usr/bin:/bin')
      expect(finalEnv.HOME).toBe('/tmp/human-home')
      expect(finalEnv.ORCA_AGENT_HOOK_TOKEN).toBeUndefined()
      expect(finalEnv.USER_BASH_AMBIENT_SECRET).toBeUndefined()
      expect(finalEnv.ORCA_WORKSPACE_ID).toBeUndefined()
      expect(finalEnv.ORCA_TERMINAL_HANDLE).toBeUndefined()
      expect(finalEnv.ORCA_AGENT_HOOK_NODE).toBeUndefined()
    } finally {
      if (prevHookToken === undefined) {
        delete process.env.ORCA_AGENT_HOOK_TOKEN
      } else {
        process.env.ORCA_AGENT_HOOK_TOKEN = prevHookToken
      }
      if (prevAmbientSecret === undefined) {
        delete process.env.USER_BASH_AMBIENT_SECRET
      } else {
        process.env.USER_BASH_AMBIENT_SECRET = prevAmbientSecret
      }
    }
  })

  it('leaves ordinary terminal creation unchanged when oneShotCommand and isolateEnvironment are absent', async () => {
    const fixture = await setupMainOwnedWorkspace()
    const { runtime } = fixture
    const buildWorkspaceEnvSpy = vi.spyOn(
      runtime as unknown as { buildTerminalWorkspaceEnv: (...args: unknown[]) => unknown },
      'buildTerminalWorkspaceEnv'
    )
    const injectProjectEnvSpy = vi
      .spyOn(terminalProjectEnv, 'injectTerminalProjectEnv')
      .mockResolvedValue()

    const deps = {
      ...makeRuntimePtySpawnTestDeps(),
      store: (runtime as unknown as { store: unknown }).store as never
    }
    let capturedSpawnArgs: Record<string, unknown> | undefined
    let capturedPtySpawnOpts: Record<string, unknown> | undefined
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createTerminal exercises only spawn/write/kill/getForegroundProcess.
    runtime.setPtyController({
      spawn: async (args: Record<string, unknown>) => {
        capturedSpawnArgs = args
        const ctx = createRuntimePtySpawnState(deps, args as never)
        await prepareRuntimePtySpawn(ctx)
        await buildRuntimePtySpawnOptions(ctx)
        capturedPtySpawnOpts = ctx.spawnOptions as unknown as Record<string, unknown>
        const spawned = await adapter.spawn(ctx.spawnOptions)
        fixture.bindPane(args.tabId as string, args.leafId as string, spawned.id)
        return spawned
      },
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null
    } as never)
    vi.spyOn(runtime, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
      id: WORKTREE_ID,
      path: dir,
      connectionId: null,
      repo: null,
      folderWorkspace: null
    })

    await runtime.createTerminal(`id:${WORKTREE_ID}`, {
      surfaceOwner: false,
      cwd: dir,
      env: { PATH: '/usr/bin:/bin' }
    })

    expect(buildWorkspaceEnvSpy).toHaveBeenCalledTimes(1)
    expect(injectProjectEnvSpy).toHaveBeenCalledTimes(1)
    expect('oneShotCommand' in (capturedSpawnArgs ?? {})).toBe(false)
    expect('isolateEnvironment' in (capturedSpawnArgs ?? {})).toBe(false)
    expect('oneShotCommand' in (capturedPtySpawnOpts ?? {})).toBe(false)
    expect('isolateEnvironment' in (capturedPtySpawnOpts ?? {})).toBe(false)
    expect(capturedSubprocessOpts).toHaveLength(1)
    expect('oneShotCommand' in capturedSubprocessOpts[0]!).toBe(false)
    expect('isolateEnvironment' in capturedSubprocessOpts[0]!).toBe(false)
    expect(capturedSubprocessOpts[0]!.env?.ORCA_WORKSPACE_ID).toBe(WORKTREE_ID)
  })

  it('rejects raw daemon admission when oneShotAuthToken is missing or wrong', async () => {
    const rawClient = new DaemonClient({ socketPath, tokenPath })
    try {
      await rawClient.ensureConnected()
      expect(rawClient.getDaemonIdentity()?.oneShotIsolation).toBe(true)

      await expect(
        rawClient.request('createOrAttach', {
          sessionId: 'raw-unauth-missing',
          cols: 80,
          rows: 24,
          cwd: dir,
          oneShotCommand: 'id',
          isolateEnvironment: true
        })
      ).rejects.toThrow('one_shot_isolation_unauthorized')

      await expect(
        rawClient.request('createOrAttach', {
          sessionId: 'raw-unauth-wrong',
          cols: 80,
          rows: 24,
          cwd: dir,
          oneShotCommand: 'id',
          isolateEnvironment: true,
          oneShotAuthToken: 'wrong-capability-token'
        })
      ).rejects.toThrow('one_shot_isolation_unauthorized')

      expect(capturedSubprocessOpts).toHaveLength(0)
    } finally {
      rawClient.disconnect()
    }
  })

  it('fails closed when connected to an unsupported daemon without oneShotIsolation capability', async () => {
    const legacyDir = mkdtempSync(join(tmpdir(), 'user-bash-legacy-daemon-'))
    const legacySocketPath = getDaemonSocketPath(legacyDir)
    const legacyTokenPath = join(legacyDir, 'legacy.token')
    const legacySpawns: SpawnSubprocessOpts[] = []
    const legacyServer = new DaemonServer({
      socketPath: legacySocketPath,
      tokenPath: legacyTokenPath,
      spawnSubprocess: (opts) => {
        legacySpawns.push(opts)
        return createMockSubprocess()
      },
      hostTerminalLedgerDir: join(legacyDir, 'terminals')
    })
    const legacyAdapter = new DaemonPtyAdapter({
      socketPath: legacySocketPath,
      tokenPath: legacyTokenPath,
      oneShotIsolationAuthToken: TEST_ONE_SHOT_CAPABILITY
    })
    try {
      await legacyServer.start()
      await expect(
        legacyAdapter.spawn({
          cols: 80,
          rows: 24,
          cwd: legacyDir,
          oneShotCommand: 'id',
          isolateEnvironment: true
        })
      ).rejects.toThrow('one_shot_isolation_unsupported')
      expect(legacySpawns).toHaveLength(0)
    } finally {
      legacyAdapter.dispose()
      await legacyServer.shutdown()
      rmSync(legacyDir, { recursive: true, force: true })
    }
  })

  it('fails closed on non-daemon fallback providers instead of opening a normal local shell', async () => {
    const deps = makeRuntimePtySpawnTestDeps()
    setLocalPtyProvider(new LocalPtyProvider())
    const localCtx = createRuntimePtySpawnState(deps, {
      cols: 80,
      rows: 24,
      cwd: dir,
      oneShotCommand: 'id',
      isolateEnvironment: true
    })
    await expect(prepareRuntimePtySpawn(localCtx)).rejects.toThrow(
      'one_shot_isolation_requires_daemon'
    )

    // Degraded daemon routing fresh spawns to local fallback must also refuse.
    setLocalPtyProvider({
      routesFreshSpawnsToLocalProvider: true
    } as never)
    const degradedCtx = createRuntimePtySpawnState(deps, {
      cols: 80,
      rows: 24,
      cwd: dir,
      isolateEnvironment: true
    })
    await expect(prepareRuntimePtySpawn(degradedCtx)).rejects.toThrow(
      'one_shot_isolation_requires_daemon'
    )
  })

  async function withFastExitDaemonRuntime(
    spawnSubprocess: TerminalHostOptions['spawnSubprocess'],
    run: (ctx: {
      fastDir: string
      runtime: Awaited<ReturnType<typeof setupMainOwnedWorkspace>>['runtime']
      adapter: DaemonPtyAdapter
    }) => Promise<void>
  ): Promise<void> {
    const fastDir = mkdtempSync(join(tmpdir(), 'user-bash-fast-exit-'))
    const fastSocketPath = getDaemonSocketPath(fastDir)
    const fastTokenPath = join(fastDir, 'fast.token')
    const fastServer = new DaemonServer({
      socketPath: fastSocketPath,
      tokenPath: fastTokenPath,
      oneShotIsolationAuthToken: TEST_ONE_SHOT_CAPABILITY,
      spawnSubprocess,
      hostTerminalLedgerDir: join(fastDir, 'terminals')
    })
    const fastAdapter = new DaemonPtyAdapter({
      socketPath: fastSocketPath,
      tokenPath: fastTokenPath,
      oneShotIsolationAuthToken: TEST_ONE_SHOT_CAPABILITY
    })
    try {
      await fastServer.start()
      setLocalPtyProvider(fastAdapter)
      const fixture = await setupMainOwnedWorkspace()
      const { runtime } = fixture
      const deps = {
        ...makeRuntimePtySpawnTestDeps(),
        runtime: runtime as never,
        store: (runtime as unknown as { store: unknown }).store as never
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createTerminal exercises only spawn/write/kill/getForegroundProcess.
      runtime.setPtyController({
        spawn: (args: Parameters<typeof spawnPtyFromRuntimeController>[1]) =>
          spawnPtyFromRuntimeController(deps, args),
        write: () => true,
        kill: () => true,
        getForegroundProcess: async () => null
      } as never)
      vi.spyOn(runtime, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
        id: WORKTREE_ID,
        path: fastDir,
        connectionId: null,
        repo: null,
        folderWorkspace: null
      })
      await run({ fastDir, runtime, adapter: fastAdapter })
    } finally {
      fastAdapter.dispose()
      await fastServer.shutdown()
      rmSync(fastDir, { recursive: true, force: true })
    }
  }

  it('settles an immediately-exiting one-shot through launchUserBashPty with exit code and fenced snapshot', async () => {
    vi.stubEnv('SHELL', '/bin/sh')
    // Force async @xterm/headless parsing so missing the emulator write fence drops queued output.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spy forces async terminal.write path to prove write fencing.
    vi.spyOn(
      HeadlessEmulator.prototype as unknown as { tryWriteSync: () => boolean },
      'tryWriteSync'
    ).mockReturnValue(false)

    await withFastExitDaemonRuntime(
      () =>
        createMockSubprocess({
          output: 'alpha-line\r\nbeta-line\r\ngamma-line\r\n',
          code: 7
        }),
      async ({ runtime }) => {
        const launched = await launchUserBashPty(runtime, {
          workspaceId: WORKTREE_ID,
          command: 'printf "alpha\\nbeta\\ngamma\\n" && exit 7'
        })

        expect(launched.status).toBe('completed')
        if (launched.status !== 'completed') {
          throw new Error('Expected completed one-shot launch')
        }
        expect(launched.ptyId).toBeTruthy()
        expect(launched.exitedBeforeSpawnReply).toBe(true)
        expect(launched.exitCode).toBe(7)
        expect(launched.snapshot).toContain('alpha-line')
        expect(launched.snapshot).toContain('beta-line')
        expect(launched.snapshot).toContain('gamma-line')
      }
    )
  })

  it('keeps the daemon snapshot when an exit event wins the race against the spawn reply', async () => {
    vi.stubEnv('SHELL', '/bin/sh')
    await withFastExitDaemonRuntime(
      () =>
        createMockSubprocess({
          output: 'race-snap-1\r\nrace-snap-2\r\n',
          code: 7
        }),
      async ({ runtime, adapter }) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test injects a raced exit frame on DaemonClient before finishSpawn runs.
        const client = (
          adapter as unknown as {
            client: {
              request: (type: string, payload: unknown, ...rest: unknown[]) => Promise<unknown>
              eventListeners: {
                each: (visit: (listener: (event: unknown) => void) => void) => void
              }
            }
          }
        ).client
        const origRequest = client.request.bind(client)
        vi.spyOn(client, 'request').mockImplementation(
          async (type: string, payload: unknown, ...rest: unknown[]) => {
            const reply = (await origRequest(type, payload, ...rest)) as {
              incarnationId?: string
              snapshot?: unknown
            }
            if (type === 'createOrAttach') {
              expect(reply.snapshot).toBeTruthy()
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createOrAttach payload includes sessionId.
              const sessionId = (payload as { sessionId: string }).sessionId
              const exitEvent = {
                type: 'event',
                event: 'exit',
                sessionId,
                payload: { code: 7, incarnationId: reply.incarnationId }
              }
              client.eventListeners.each((listener) => listener(exitEvent))
            }
            return reply
          }
        )

        const launched = await launchUserBashPty(runtime, {
          workspaceId: WORKTREE_ID,
          command: 'printf "race-snap-1\\nrace-snap-2\\n" && exit 7'
        })

        expect(launched.status).toBe('completed')
        if (launched.status !== 'completed') {
          throw new Error('Expected completed one-shot launch')
        }
        expect(launched.exitedBeforeSpawnReply).toBe(true)
        expect(launched.exitCode).toBe(7)
        expect(launched.snapshot).toContain('race-snap-1')
        expect(launched.snapshot).toContain('race-snap-2')
      }
    )
  })

  it('keeps pre-exit streamed output when a live-at-attach one-shot exits over the stream before spawn reply resolves', async () => {
    vi.stubEnv('SHELL', '/bin/sh')
    const deferred = createDeferredMockSubprocess()
    await withFastExitDaemonRuntime(
      () => deferred.subprocess,
      async ({ runtime, adapter }) => {
        let resolveExitSeen!: () => void
        const exitSeen = new Promise<void>((resolve) => {
          resolveExitSeen = resolve
        })
        const unsubExit = adapter.onExit((event) => {
          if (event.code === 9) {
            resolveExitSeen()
          }
        })
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test holds createOrAttach reply until stream data+exit arrive from daemon.
        const client = (
          adapter as unknown as {
            client: {
              request: (type: string, payload: unknown, ...rest: unknown[]) => Promise<unknown>
            }
          }
        ).client
        const origRequest = client.request.bind(client)
        vi.spyOn(client, 'request').mockImplementation(
          async (type: string, payload: unknown, ...rest: unknown[]) => {
            const reply = (await origRequest(type, payload, ...rest)) as { snapshot: unknown }
            if (type === 'createOrAttach') {
              expect(reply.snapshot).toBeNull()
              deferred.emitData('stream-line-1\r\nstream-line-2\r\n')
              deferred.emitExit(9)
              await exitSeen
            }
            return reply
          }
        )
        try {
          const launched = await launchUserBashPty(runtime, {
            workspaceId: WORKTREE_ID,
            command: 'printf "stream-line-1\\nstream-line-2\\n" && exit 9'
          })

          expect(launched.status).toBe('completed')
          if (launched.status !== 'completed') {
            throw new Error('Expected completed one-shot launch')
          }
          expect(launched.exitedBeforeSpawnReply).toBe(true)
          expect(launched.exitCode).toBe(9)
          expect(launched.snapshot).toContain('stream-line-1')
          expect(launched.snapshot).toContain('stream-line-2')
        } finally {
          unsubExit()
        }
      }
    )
  })
})

describe('public create entry points drop or reject oneShotCommand and isolateEnvironment', () => {
  it('RPC terminal.create strips both fields at schema validation and handler dispatch', async () => {
    const parsed = TerminalCreateParams.parse({
      worktree: `id:${WORKTREE_ID}`,
      command: 'echo ok',
      oneShotCommand: 'id',
      isolateEnvironment: true
    }) as Record<string, unknown>
    expect('oneShotCommand' in parsed).toBe(false)
    expect('isolateEnvironment' in parsed).toBe(false)

    const createMethod = TERMINAL_LIFECYCLE_METHODS.find((m) => m.name === 'terminal.create')!
    const createTerminal = vi.fn(
      async (_selector: string | undefined, _opts: Record<string, unknown>) => ({
        handle: 'term-1',
        tabId: 'tab-1',
        worktreeId: WORKTREE_ID,
        title: null,
        surface: 'visible' as const
      })
    )
    const startWindowTabTerminal = vi.fn(
      (_worktreeId: string, _pane: unknown, _opts: Record<string, unknown>) =>
        Promise.resolve({ handle: 'term-2' })
    )
    const runtime = {
      answerLayoutWrite: <T>(fn: () => Promise<T>) => fn(),
      tabListHolderOf: async () => undefined,
      dedupeTerminalCreate: async (
        _client: string,
        selector: string | undefined,
        _mutationId: string | undefined,
        _reconcile: boolean,
        fn: (selector: string | undefined, handle?: string) => Promise<unknown>
      ) => fn(selector),
      createTerminal,
      startWindowTabTerminal
    }

    await createMethod.handler(
      {
        worktree: `id:${WORKTREE_ID}`,
        command: 'echo ok',
        oneShotCommand: 'id',
        isolateEnvironment: true
      } as never,
      { runtime } as never
    )
    expect(createTerminal).toHaveBeenCalledTimes(1)
    const runtimeOpts = createTerminal.mock.calls[0]![1] as Record<string, unknown>
    expect('oneShotCommand' in runtimeOpts).toBe(false)
    expect('isolateEnvironment' in runtimeOpts).toBe(false)

    await createMethod.handler(
      {
        worktree: `id:${WORKTREE_ID}`,
        windowTab: true,
        tabId: 'tab-1',
        leafId: '11111111-1111-4111-8111-111111111111',
        oneShotCommand: 'id',
        isolateEnvironment: true
      } as never,
      { runtime, caller: { kind: 'desktop' } } as never
    )
    expect(startWindowTabTerminal).toHaveBeenCalledTimes(1)
    const windowTabOpts = startWindowTabTerminal.mock.calls[0]![2] as Record<string, unknown>
    expect('oneShotCommand' in windowTabOpts).toBe(false)
    expect('isolateEnvironment' in windowTabOpts).toBe(false)
  })

  it('IPC pty:spawn drops oneShotCommand and isolateEnvironment even if supplied by a renderer', async () => {
    const runtimeDeps = makeRuntimePtySpawnTestDeps()
    const ipcDeps = {
      ...runtimeDeps,
      transitionSpawnHiddenRendererPtyDeliveryState: () => {}
    } as unknown as PtySpawnIpcDeps
    const craftedArgs = {
      cols: 80,
      rows: 24,
      cwd: REPO.path,
      oneShotCommand: 'id',
      isolateEnvironment: true
    } as unknown as PtySpawnIpcArgs
    const ctx = createPtyIpcSpawnState(ipcDeps, craftedArgs)
    ctx.cwd = REPO.path
    ctx.isDaemonHostSpawn = true
    ctx.effectiveSessionId = 'ipc-session-1'
    await buildPtyIpcSpawnOptions(ctx)

    expect('oneShotCommand' in ctx.spawnOptions).toBe(false)
    expect('isolateEnvironment' in ctx.spawnOptions).toBe(false)
  })

  it('CLI terminal create never forwards oneShotCommand or isolateEnvironment flags', async () => {
    const calls: { method: string; params: Record<string, unknown> }[] = []
    const client = {
      isRemote: false,
      call: async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params })
        return {
          result: {
            terminal: { handle: 'term-cli', tabId: 'tab-cli', worktreeId: WORKTREE_ID, title: null }
          }
        }
      }
    }
    const flags = new Map<string, string | boolean>([
      ['worktree', `id:${WORKTREE_ID}`],
      ['one-shot-command', 'id'],
      ['oneShotCommand', 'id'],
      ['isolate-environment', true],
      ['isolateEnvironment', true]
    ])
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await TERMINAL_HANDLERS['terminal create']!({
        flags,
        client: client as never,
        cwd: REPO.path,
        json: true
      } as never)
    } finally {
      logSpy.mockRestore()
    }
    expect(calls).toHaveLength(1)
    expect(calls[0]!.method).toBe('terminal.create')
    expect('oneShotCommand' in calls[0]!.params).toBe(false)
    expect('isolateEnvironment' in calls[0]!.params).toBe(false)
  })
})
