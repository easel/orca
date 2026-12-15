/* oxlint-disable typescript/consistent-type-assertions -- SAFETY: test doubles supply only the fields the code under test reads. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as SpawnPreflight from './spawn-preflight'

const { ptySpawn, wrapMacosTccMock } = vi.hoisted(() => ({
  ptySpawn: vi.fn(),
  wrapMacosTccMock: vi.fn((file: string, args: string[]) => ({ file, args }))
}))

vi.mock('node-pty', () => ({ spawn: ptySpawn }))
vi.mock('../../windows/windows-pty-job', () => ({ assignHostProcessToKillOnCloseJob: vi.fn() }))
vi.mock('@orca/process-host/wsl-distro-allowlist', () => ({ assertWslDistroAllowed: vi.fn() }))
vi.mock('../process-scopes/terminal-scopes-runtime', () => ({
  wrapPtySpawnInTerminalScope: (file: string, args: string[], env: Record<string, string>) => ({
    file,
    args,
    env
  })
}))
vi.mock('../../providers/shell-launch/macos/tcc-login-shell', () => ({
  hostReportsChildExitStatus: (file: string) => file !== '/usr/bin/login',
  wrapShellSpawnForMacosTccAttribution: wrapMacosTccMock
}))
vi.mock('./conpty-startup-input-reader', () => ({
  spawnConptyWithInputReader: (spawn: () => Promise<unknown>) => spawn()
}))
vi.mock('./daemon-pty-physical-owner', () => ({
  createDaemonPtyPhysicalOwner: () => ({
    completion: Promise.resolve(),
    exitCode: () => null,
    recover: async () => {},
    observeExit: () => {}
  })
}))
vi.mock('./spawn-preflight', async (importOriginal) => {
  const actual = await importOriginal<typeof SpawnPreflight>()
  return {
    ...actual,
    preflightPtySpawn: vi.fn(async () => undefined)
  }
})
vi.mock('./subprocess-handle', () => ({
  createDaemonPtySubprocessHandle: (args: Record<string, unknown>) => args
}))
vi.mock('../../node-runtime/managed-runtime-release-users', () => ({
  noteTerminalRuntimeReleaseUser: vi.fn()
}))

const originalPlatform = process.platform
const originalUseRustPtyHost = process.env.ORCA_USE_RUST_PTY_HOST

describe('spawnNativeDaemonPty on Windows', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    process.env.ORCA_USE_RUST_PTY_HOST = '0'
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    if (originalUseRustPtyHost === undefined) {
      delete process.env.ORCA_USE_RUST_PTY_HOST
    } else {
      process.env.ORCA_USE_RUST_PTY_HOST = originalUseRustPtyHost
    }
    vi.restoreAllMocks()
    ptySpawn.mockReset()
    wrapMacosTccMock.mockReset()
    wrapMacosTccMock.mockImplementation((file: string, args: string[]) => ({ file, args }))
  })

  it('retries on the system ConPTY when the bundled one cannot launch (#47506)', async () => {
    const proc = { pid: 1 }
    ptySpawn.mockImplementation(
      (_file: string, _args: string[], opts: { useConptyDll: boolean }) => {
        if (opts.useConptyDll) {
          throw new Error(
            'Cannot launch conpty: ConptyCreatePseudoConsole failed with HRESULT 0x80070005'
          )
        }
        return proc
      }
    )
    const { spawnNativeDaemonPty } = await import('./native-pty-spawn')
    const spawned = await spawnNativeDaemonPty({
      shellPath: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
      shellArgs: [],
      spawnCwd: 'C:\\Users\\user',
      env: {},
      cols: 80,
      rows: 24,
      windowsFallbackAttempts: []
    })
    expect(spawned.process).toBe(proc)
    expect(ptySpawn.mock.calls.map((call) => call[2].useConptyDll)).toEqual([true, false])
  })
})

describe('spawnNativeDaemonPty on macOS', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    process.env.ORCA_USE_RUST_PTY_HOST = '0'
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    if (originalUseRustPtyHost === undefined) {
      delete process.env.ORCA_USE_RUST_PTY_HOST
    } else {
      process.env.ORCA_USE_RUST_PTY_HOST = originalUseRustPtyHost
    }
    vi.restoreAllMocks()
    ptySpawn.mockReset()
    wrapMacosTccMock.mockReset()
    wrapMacosTccMock.mockImplementation((file: string, args: string[]) => ({ file, args }))
  })

  it('skips /usr/bin/login wrapping when preserveChildExitStatus is true so one-shot exit codes survive', async () => {
    const proc = { pid: 2 }
    ptySpawn.mockReturnValue(proc)
    wrapMacosTccMock.mockImplementation((file: string, args: string[]) => ({
      file: '/usr/bin/login',
      args: [
        '-flpq',
        'alice',
        '/bin/bash',
        '-c',
        'exec -l -- "$@"',
        'orca-tcc-login',
        file,
        ...args
      ]
    }))
    const strategy = vi.fn()
    const { spawnNativeDaemonPty } = await import('./native-pty-spawn')

    const direct = await spawnNativeDaemonPty({
      shellPath: '/bin/zsh',
      shellArgs: ['-c', 'exit 42'],
      spawnCwd: '/tmp',
      env: { SHELL: '/bin/zsh' },
      cols: 80,
      rows: 24,
      windowsFallbackAttempts: [],
      preserveChildExitStatus: true,
      onMacosTccSpawnStrategy: strategy
    })

    expect(direct.reportsChildExitStatus).toBe(true)
    expect(wrapMacosTccMock).not.toHaveBeenCalled()
    expect(ptySpawn).toHaveBeenCalledWith(
      '/bin/zsh',
      ['-c', 'exit 42'],
      expect.objectContaining({ cwd: '/tmp' })
    )
    expect(strategy).toHaveBeenCalledWith('direct')

    const wrapped = await spawnNativeDaemonPty({
      shellPath: '/bin/zsh',
      shellArgs: ['-l'],
      spawnCwd: '/tmp',
      env: { SHELL: '/bin/zsh' },
      cols: 80,
      rows: 24,
      windowsFallbackAttempts: []
    })
    expect(wrapped.reportsChildExitStatus).toBe(false)
    expect(wrapMacosTccMock).toHaveBeenCalledTimes(1)
  })

  it('wires oneShotCommand through createPtySubprocess to skip /usr/bin/login and preserve exit status', async () => {
    const proc = { pid: 3, onData: vi.fn(), onExit: vi.fn() }
    ptySpawn.mockReturnValue(proc)
    wrapMacosTccMock.mockImplementation((file: string, args: string[]) => ({
      file: '/usr/bin/login',
      args: [
        '-flpq',
        'alice',
        '/bin/bash',
        '-c',
        'exec -l -- "$@"',
        'orca-tcc-login',
        file,
        ...args
      ]
    }))
    const strategy = vi.fn()
    const { createPtySubprocess } = await import('./pty-subprocess')

    const oneShotHandle = (await createPtySubprocess({
      sessionId: 'user-bash-mac',
      cols: 80,
      rows: 24,
      cwd: '/tmp',
      shellOverride: '/bin/sh',
      oneShotCommand: 'exit 42',
      isolateEnvironment: true,
      env: { SHELL: '/bin/sh' },
      onMacosTccSpawnStrategy: strategy
    })) as unknown as { reportsChildExitStatus: boolean; retainStartupOutput?: boolean }

    expect(oneShotHandle.reportsChildExitStatus).toBe(true)
    expect(oneShotHandle.retainStartupOutput).toBe(true)
    expect(wrapMacosTccMock).not.toHaveBeenCalled()
    expect(ptySpawn).toHaveBeenCalledWith(
      '/bin/sh',
      ['-c', 'exit 42'],
      expect.objectContaining({ cwd: '/tmp' })
    )
    expect(strategy).toHaveBeenCalledWith('direct')

    const interactiveHandle = (await createPtySubprocess({
      sessionId: 'interactive-mac',
      cols: 80,
      rows: 24,
      cwd: '/tmp',
      shellOverride: '/bin/sh'
    })) as unknown as { reportsChildExitStatus: boolean; retainStartupOutput?: boolean }

    expect(interactiveHandle.reportsChildExitStatus).toBe(false)
    expect(interactiveHandle.retainStartupOutput).toBeUndefined()
    expect(wrapMacosTccMock).toHaveBeenCalledTimes(1)
  })
})
