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
import { launchUserBashPty } from './user-bash-pty-launch'

type SpawnSubprocessOpts = Parameters<TerminalHostOptions['spawnSubprocess']>[0]

function createDeferredMockSubprocess(initialOutput?: string | readonly string[]): {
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
      kill: () => onExitCb?.(0),
      terminateOwnedTree: () => 'unavailable' as const,
      forceKill: () => onExitCb?.(0),
      signal() {},
      onData(callback) {
        onDataCb = callback
        for (const chunk of typeof initialOutput === 'string'
          ? [initialOutput]
          : (initialOutput ?? [])) {
          callback(chunk)
        }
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

function createMockSubprocess(immediateExit?: {
  output?: string | readonly string[]
  code: number
}): SubprocessHandle {
  const { subprocess, emitExit } = createDeferredMockSubprocess(immediateExit?.output)
  const baseOnExit = subprocess.onExit
  return {
    ...subprocess,
    onExit(callback) {
      baseOnExit(callback)
      if (immediateExit) {
        callback(immediateExit.code)
      }
    },
    kill: () => emitExit(immediateExit?.code ?? 0),
    forceKill: () => emitExit(immediateExit?.code ?? 0)
  }
}

type TestDaemonClient = {
  request: (type: string, payload: unknown, ...rest: unknown[]) => Promise<unknown>
  onEvent: (listener: (event: unknown) => void) => () => void
  eventListeners: { each: (visit: (listener: (event: unknown) => void) => void) => void }
}

function getAdapterClient(adapter: DaemonPtyAdapter): TestDaemonClient {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests spy on client.request and inject control frames on DaemonClient.
  return (adapter as unknown as { client: TestDaemonClient }).client
}

function waitForExitCode(
  adapter: DaemonPtyAdapter,
  code: number
): { promise: Promise<void>; dispose: () => void } {
  const deferred = Promise.withResolvers<void>()
  // The spawn result owns an early one-shot completion, so wait for the stream frame.
  const dispose = getAdapterClient(adapter).onEvent((raw) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: daemon stream frames are untyped JSON events.
    const event = raw as { event?: string; payload?: { code?: number } }
    if (event.event === 'exit' && event.payload?.code === code) {
      deferred.resolve()
    }
  })
  return { promise: deferred.promise, dispose }
}

function expectCompletedOneShot(
  launched: Awaited<ReturnType<typeof launchUserBashPty>>,
  exitCode: number,
  snapshot: string
): void {
  expect(launched).toMatchObject({
    status: 'completed',
    exitedBeforeSpawnReply: true,
    exitCode,
    snapshot
  })
}

async function runDeferredStreamExitRace(
  adapter: DaemonPtyAdapter,
  deferred: ReturnType<typeof createDeferredMockSubprocess>,
  opts: {
    postAttachData: string
    exitCode: number
    runLaunch: () => ReturnType<typeof launchUserBashPty>
  }
) {
  const exitSeen = waitForExitCode(adapter, opts.exitCode)
  const client = getAdapterClient(adapter)
  const origRequest = client.request.bind(client)
  vi.spyOn(client, 'request').mockImplementation(
    async (type: string, payload: unknown, ...rest: unknown[]) => {
      const reply = (await origRequest(type, payload, ...rest)) as { snapshot: unknown }
      if (type === 'createOrAttach') {
        expect(reply.snapshot).toBeNull()
        if (opts.postAttachData.length > 0) {
          deferred.emitData(opts.postAttachData)
        }
        deferred.emitExit(opts.exitCode)
        await exitSeen.promise
      }
      return reply
    }
  )
  try {
    return await opts.runLaunch()
  } finally {
    exitSeen.dispose()
  }
}

const TEST_ONE_SHOT_CAPABILITY = 'test-per-launch-one-shot-capability-token'

function installCapturedController(
  fixture: Awaited<ReturnType<typeof setupMainOwnedWorkspace>>,
  adapter: DaemonPtyAdapter,
  cwd: string
) {
  const { runtime } = fixture
  const deps = {
    ...makeRuntimePtySpawnTestDeps(),
    store: (runtime as unknown as { store: unknown }).store as never
  }
  const captured: {
    spawnArgs?: Record<string, unknown>
    ptySpawnOpts?: Record<string, unknown>
  } = {}
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createTerminal exercises only spawn/write/kill/getForegroundProcess.
  runtime.setPtyController({
    spawn: async (args: Record<string, unknown>) => {
      captured.spawnArgs = args
      const ctx = createRuntimePtySpawnState(deps, args as never)
      await prepareRuntimePtySpawn(ctx)
      await buildRuntimePtySpawnOptions(ctx)
      captured.ptySpawnOpts = ctx.spawnOptions as unknown as Record<string, unknown>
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
    path: cwd,
    connectionId: null,
    repo: null,
    folderWorkspace: null
  })
  return captured
}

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

    const captured = installCapturedController(fixture, adapter, dir)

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
    expect(captured.spawnArgs).toMatchObject({
      oneShotCommand: 'printf ok',
      isolateEnvironment: true
    })
    expect(captured.ptySpawnOpts).toMatchObject({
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

    vi.stubEnv('ORCA_AGENT_HOOK_TOKEN', 'ambient-daemon-hook')
    vi.stubEnv('USER_BASH_AMBIENT_SECRET', 'ambient-secret')
    const finalEnv = createDaemonPtyEnvironment(finalOpts)
    expect(finalEnv).toMatchObject({ PATH: '/usr/bin:/bin', HOME: '/tmp/human-home' })
    const forbidden =
      'ORCA_AGENT_HOOK_TOKEN USER_BASH_AMBIENT_SECRET ORCA_WORKSPACE_ID ORCA_TERMINAL_HANDLE ORCA_AGENT_HOOK_NODE'
    for (const key of forbidden.split(' ')) {
      expect(finalEnv[key]).toBeUndefined()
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

    const captured = installCapturedController(fixture, adapter, dir)

    await runtime.createTerminal(`id:${WORKTREE_ID}`, {
      surfaceOwner: false,
      cwd: dir,
      env: { PATH: '/usr/bin:/bin' }
    })

    expect(buildWorkspaceEnvSpy).toHaveBeenCalledTimes(1)
    expect(injectProjectEnvSpy).toHaveBeenCalledTimes(1)
    expect('oneShotCommand' in (captured.spawnArgs ?? {})).toBe(false)
    expect('isolateEnvironment' in (captured.spawnArgs ?? {})).toBe(false)
    expect('oneShotCommand' in (captured.ptySpawnOpts ?? {})).toBe(false)
    expect('isolateEnvironment' in (captured.ptySpawnOpts ?? {})).toBe(false)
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
    }) => Promise<void>,
    opts?: { respawn?: () => Promise<undefined> }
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
      oneShotIsolationAuthToken: TEST_ONE_SHOT_CAPABILITY,
      ...(opts?.respawn ? { respawn: opts.respawn } : {})
    })
    try {
      await fastServer.start()
      setLocalPtyProvider(fastAdapter)
      const { runtime } = await setupMainOwnedWorkspace()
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

  it('captures exact bytes on immediate exit without emulator snapshotting', async () => {
    vi.stubEnv('SHELL', '/bin/sh')
    await withFastExitDaemonRuntime(
      () =>
        createMockSubprocess({
          output: ['alpha-line\r\n', 'beta-line\r\n', 'gamma-line\r\n'],
          code: 7
        }),
      async ({ runtime }) => {
        const launched = await launchUserBashPty(runtime, {
          workspaceId: WORKTREE_ID,
          command: 'printf "alpha\\nbeta\\ngamma\\n" && exit 7'
        })
        expect(launched.ptyId).toBeTruthy()
        expectCompletedOneShot(launched, 7, 'alpha-line\r\nbeta-line\r\ngamma-line\r\n')
      }
    )
  })

  it('keeps single-source oneShotOutput when an exit event wins the race against an immediate-exit spawn reply', async () => {
    vi.stubEnv('SHELL', '/bin/sh')
    await withFastExitDaemonRuntime(
      () => createMockSubprocess({ output: 'race-snap-1\r\nrace-snap-2\r\n', code: 7 }),
      async ({ runtime, adapter }) => {
        const client = getAdapterClient(adapter)
        const origRequest = client.request.bind(client)
        vi.spyOn(client, 'request').mockImplementation(
          async (type: string, payload: unknown, ...rest: unknown[]) => {
            const reply = (await origRequest(type, payload, ...rest)) as {
              incarnationId?: string
              snapshot?: unknown
              oneShotOutput?: string
            }
            if (type === 'createOrAttach') {
              expect(reply.snapshot).toBeNull()
              expect(reply.oneShotOutput).toBe('race-snap-1\r\nrace-snap-2\r\n')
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
        expectCompletedOneShot(launched, 7, 'race-snap-1\r\nrace-snap-2\r\n')
      }
    )
  })

  it.each([
    [
      'emitted only before attach',
      ['pre-only-1\r\n', 'pre-only-2\r\n'] as const,
      '',
      5,
      'pre-only-1\r\npre-only-2\r\n'
    ],
    [
      'emitted only after attach',
      undefined,
      'stream-line-1\r\nstream-line-2\r\n',
      9,
      'stream-line-1\r\nstream-line-2\r\n'
    ],
    [
      'split across attach including a mid-ANSI escape sequence',
      ['pre-attach-1\r\n', '\x1b[3', '1mred'] as const,
      '!\x1b[0m\r\npost-attach-3\r\n',
      9,
      'pre-attach-1\r\n\x1b[31mred!\x1b[0m\r\npost-attach-3\r\n'
    ]
  ])(
    'captures exact bytes %s when exit follows attach before spawn reply',
    async (_label, initialOutput, postAttachData, exitCode, expected) => {
      vi.stubEnv('SHELL', '/bin/sh')
      const deferred = createDeferredMockSubprocess(initialOutput)
      await withFastExitDaemonRuntime(
        () => deferred.subprocess,
        async ({ runtime, adapter }) => {
          const launched = await runDeferredStreamExitRace(adapter, deferred, {
            postAttachData,
            exitCode,
            runLaunch: () =>
              launchUserBashPty(runtime, { workspaceId: WORKTREE_ID, command: 'echo ok' })
          })
          expectCompletedOneShot(launched, exitCode, expected)
        }
      )
    }
  )

  async function runRetriedCreate(
    adapter: DaemonPtyAdapter,
    runtime: Awaited<ReturnType<typeof setupMainOwnedWorkspace>>['runtime'],
    command: string,
    waitForCode: number,
    onAttempt1: (reply: { isNew?: boolean }) => Promise<void>,
    onAttempt2: (reply: { isNew?: boolean }) => Promise<void>
  ) {
    const exitSeen = waitForExitCode(adapter, waitForCode)
    const client = getAdapterClient(adapter)
    const origRequest = client.request.bind(client)
    let attempts = 0
    vi.spyOn(client, 'request').mockImplementation(
      async (type: string, payload: unknown, ...rest: unknown[]) => {
        const reply = (await origRequest(type, payload, ...rest)) as {
          isNew?: boolean
          snapshot?: unknown
        }
        if (type === 'createOrAttach') {
          attempts += 1
          expect(reply.snapshot).toBeNull()
          if (attempts === 1) {
            await onAttempt1(reply)
            throw new Error('Connection lost')
          }
          await onAttempt2(reply)
          await exitSeen.promise
        }
        return reply
      }
    )
    try {
      const launched = await launchUserBashPty(runtime, { workspaceId: WORKTREE_ID, command })
      return { attempts, launched }
    } finally {
      exitSeen.dispose()
    }
  }

  it('captures exact bytes once across a retried create that reattaches to a live session', async () => {
    vi.stubEnv('SHELL', '/bin/sh')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const deferred = createDeferredMockSubprocess(['before-retry-1\r\n'])
    await withFastExitDaemonRuntime(
      () => deferred.subprocess,
      async ({ runtime, adapter }) => {
        const midDataSeen = Promise.withResolvers<void>()
        const unsubData = adapter.onData((event) => {
          if (event.data.includes('mid-live-2\r\n')) {
            midDataSeen.resolve()
          }
        })
        try {
          const { attempts, launched } = await runRetriedCreate(
            adapter,
            runtime,
            'printf "before-retry-1\\nmid-live-2\\nafter-retry-3\\n" && exit 4',
            4,
            async (reply) => {
              expect(reply.isNew).toBe(true)
              deferred.emitData('mid-live-2\r\n')
              await midDataSeen.promise
            },
            async (reply) => {
              expect(reply.isNew).toBe(false)
              deferred.emitData('after-retry-3\r\n')
              deferred.emitExit(4)
            }
          )
          expect(attempts).toBe(2)
          expectCompletedOneShot(launched, 4, 'before-retry-1\r\nmid-live-2\r\nafter-retry-3\r\n')
        } finally {
          unsubData()
        }
      },
      { respawn: async () => undefined }
    )
  })

  it('captures exact bytes once across a retried create that starts a new incarnation after stale attempt-1 exit', async () => {
    vi.stubEnv('SHELL', '/bin/sh')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const attempt1 = createDeferredMockSubprocess()
    const attempt2 = createDeferredMockSubprocess()
    let spawnCount = 0
    await withFastExitDaemonRuntime(
      () => ((spawnCount += 1) === 1 ? attempt1.subprocess : attempt2.subprocess),
      async ({ runtime, adapter }) => {
        const exit1 = waitForExitCode(adapter, 11)
        try {
          const { attempts, launched } = await runRetriedCreate(
            adapter,
            runtime,
            'printf "fresh-attempt-2\\n" && exit 6',
            6,
            async () => {
              attempt1.emitData('stale-attempt-1\r\n')
              attempt1.emitExit(11)
              await exit1.promise
            },
            async () => {
              attempt2.emitData('fresh-attempt-2\r\n')
              attempt2.emitExit(6)
            }
          )
          expect(attempts).toBe(2)
          expectCompletedOneShot(launched, 6, 'fresh-attempt-2\r\n')
        } finally {
          exit1.dispose()
        }
      },
      { respawn: async () => undefined }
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
