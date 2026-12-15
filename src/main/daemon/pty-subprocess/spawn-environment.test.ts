/* oxlint-disable typescript/consistent-type-assertions -- SAFETY: test doubles supply only the fields the code under test reads. */
import { afterEach, expect, it, vi } from 'vitest'
import { createPtyShellLaunchPlan } from './shell-launch-plan'
import { createDaemonPtyEnvironment } from './spawn-environment'
import { createPtySubprocess, type PtySubprocessOptions } from './pty-subprocess'
import type * as SpawnPreflight from './spawn-preflight'

const { spawnUnifiedPtyMock } = vi.hoisted(() => ({
  spawnUnifiedPtyMock: vi.fn()
}))

vi.mock('../../pty/rust-pty-host/pty-backend', () => ({
  prepareUnifiedPtyHost: vi.fn(async () => undefined),
  spawnUnifiedPty: spawnUnifiedPtyMock
}))
vi.mock('./spawn-preflight', async (importOriginal) => {
  const actual = await importOriginal<typeof SpawnPreflight>()
  return {
    ...actual,
    preflightPtySpawn: vi.fn(async () => undefined)
  }
})
vi.mock('./daemon-pty-physical-owner', () => ({
  createDaemonPtyPhysicalOwner: () => ({
    completion: Promise.resolve(),
    exitCode: () => null,
    recover: async () => {},
    observeExit: () => {}
  })
}))
vi.mock('./subprocess-handle', () => ({
  createDaemonPtySubprocessHandle: (args: Record<string, unknown>) => args
}))
vi.mock('../../node-runtime/managed-runtime-release-users', () => ({
  noteTerminalRuntimeReleaseUser: vi.fn()
}))
vi.mock('../../windows/windows-pty-job', () => ({
  assignHostProcessToKillOnCloseJob: vi.fn()
}))
vi.mock('./conpty-startup-input-reader', () => ({
  spawnConptyWithInputReader: (spawn: () => Promise<unknown>) => spawn()
}))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  spawnUnifiedPtyMock.mockReset()
})

it('drops the inherited Chromium crashpad pipe but keeps an explicit one (#19792)', () => {
  vi.stubEnv('Chrome_Crashpad_Pipe_Name', '\\\\.\\pipe\\crashpad_999999_DEADBEEFCAFEBABE')

  const env = createDaemonPtyEnvironment({
    sessionId: 'pane',
    cols: 80,
    rows: 24,
    env: { CHROME_CRASHPAD_PIPE_NAME: 'explicit' }
  })

  expect(
    Object.entries(env).filter(([key]) => key.toUpperCase() === 'CHROME_CRASHPAD_PIPE_NAME')
  ).toEqual([['CHROME_CRASHPAD_PIPE_NAME', 'explicit']])
})

it.skipIf(process.platform !== 'win32')(
  'exports the pane handle from a daemon PowerShell PTY (#49580)',
  () => {
    const opts = {
      sessionId: 'pane',
      cols: 80,
      rows: 24,
      cwd: 'C:\\work',
      shellOverride: 'powershell.exe',
      env: { ORCA_TERMINAL_HANDLE: 'term_daemon', ORCA_RUNTIME_SOURCE_ID: 'install-1' }
    }
    const env = createDaemonPtyEnvironment(opts)
    createPtyShellLaunchPlan(opts, env)

    expect(env.WSLENV?.split(':')).toEqual(
      expect.arrayContaining(['ORCA_TERMINAL_HANDLE/u', 'ORCA_RUNTIME_SOURCE_ID/u'])
    )
  }
)

it('suppresses the Oh-My-Zsh update prompt only for startup commands, keeping caller overrides', () => {
  vi.stubEnv('DISABLE_AUTO_UPDATE', undefined)
  const launchEnv = (opts: Partial<PtySubprocessOptions>): Record<string, string> => {
    const spawn = { sessionId: 'pane', cols: 80, rows: 24, ...opts }
    const env = createDaemonPtyEnvironment(spawn)
    createPtyShellLaunchPlan(spawn, env)
    return env
  }

  expect(launchEnv({ command: 'codex' }).DISABLE_AUTO_UPDATE).toBe('true')
  expect(launchEnv({}).DISABLE_AUTO_UPDATE).toBeUndefined()
  expect(
    launchEnv({ command: 'codex', envToDelete: ['DISABLE_AUTO_UPDATE'] }).DISABLE_AUTO_UPDATE
  ).toBeUndefined()
  expect(
    launchEnv({ command: 'codex', env: { DISABLE_AUTO_UPDATE: 'false' } }).DISABLE_AUTO_UPDATE
  ).toBe('false')
})

it('strips the compatibility layer Windows applied to Orca.exe before spawning a pane (#58145)', () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  vi.stubEnv('__COMPAT_LAYER', 'DetectorsAppHealth')

  const env = createDaemonPtyEnvironment({ sessionId: 'pane', cols: 80, rows: 24 })

  expect(env.__COMPAT_LAYER).toBeUndefined()
})

it('does not merge ambient daemon env or reinstate ORCA_AGENT_HOOK_NODE at final spawn when isolateEnvironment is true', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  vi.stubEnv('ORCA_GITEA_TOKEN', 'ambient-gitea-secret')
  vi.stubEnv('ORCA_AGENT_HOOK_TOKEN', 'ambient-hook-secret')
  vi.stubEnv('ORCA_AGENT_HOOK_NODE', 'C:\\Orca\\node.exe')
  vi.stubEnv('OMP_AGENT_DIR', 'C:\\temp\\omp-overlay')
  vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'ambient-aws-secret')
  spawnUnifiedPtyMock.mockResolvedValue({ pid: 4242, onData: vi.fn(), onExit: vi.fn() })

  await createPtySubprocess({
    sessionId: 'user-bash-win',
    cols: 100,
    rows: 30,
    cwd: 'C:\\repo',
    shellOverride: 'powershell.exe',
    oneShotCommand: 'Get-Location',
    isolateEnvironment: true,
    env: {
      USERPROFILE: 'C:\\Users\\alice',
      SystemRoot: 'C:\\Windows',
      Path: 'C:\\Windows\\System32'
    }
  })

  expect(spawnUnifiedPtyMock).toHaveBeenCalledTimes(1)
  const spawnedEnv = spawnUnifiedPtyMock.mock.calls[0]?.[2]?.env as Record<string, string>
  expect(spawnedEnv).toEqual({
    USERPROFILE: 'C:\\Users\\alice',
    SystemRoot: 'C:\\Windows',
    Path: 'C:\\Windows\\System32',
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    LANG: 'en_US.UTF-8'
  })
  expect(spawnedEnv.ORCA_GITEA_TOKEN).toBeUndefined()
  expect(spawnedEnv.ORCA_AGENT_HOOK_TOKEN).toBeUndefined()
  expect(spawnedEnv.ORCA_AGENT_HOOK_NODE).toBeUndefined()
  expect(spawnedEnv.OMP_AGENT_DIR).toBeUndefined()
  expect(spawnedEnv.AWS_SECRET_ACCESS_KEY).toBeUndefined()
})
