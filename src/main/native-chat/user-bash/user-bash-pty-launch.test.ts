import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPtyShellLaunchPlan } from '../../daemon/pty-subprocess/shell-launch-plan'
import { createDaemonPtyEnvironment } from '../../daemon/pty-subprocess/spawn-environment'
import type { PtySubprocessOptions } from '../../daemon/pty-subprocess/pty-subprocess'
import {
  HUMAN_BASH_ENV_KEYS_TO_DELETE,
  buildHumanBashEnvironment,
  buildUserBashLaunchPlan,
  launchUserBashPty,
  resolveUserBashWorkspaceCwd,
  type UserBashPtyLaunchRuntime
} from './user-bash-pty-launch'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('buildHumanBashEnvironment', () => {
  it('strips agent tokens, hook endpoints, and Orca overlays while keeping user login env', () => {
    const env = buildHumanBashEnvironment(
      {
        HOME: '/Users/alice',
        USER: 'alice',
        SHELL: '/bin/zsh',
        PATH: '/usr/local/bin:/usr/bin:/bin',
        MY_USER_SECRET: 'keep-user-env',
        ORCA_AGENT_SESSION_ID: 'agent-1',
        ORCA_AGENT_LAUNCH_TOKEN: 'launch-secret',
        ORCA_AGENT_HOOK_PORT: '43111',
        ORCA_AGENT_HOOK_TOKEN: 'hook-secret',
        ORCA_AGENT_HOOK_ENDPOINT: '/tmp/hook.sock',
        ORCA_BOT_TOOLS_TOKEN: 'bot-secret',
        ORCA_MCP_TOKEN: 'mcp-secret',
        CODEX_HOME: '/tmp/orca-codex',
        CLAUDE_CONFIG_DIR: '/tmp/orca-claude',
        PI_NO_PTY: '1',
        CLAUDECODE: '1',
        CODEX_THREAD_ID: 'thread-1',
        ORCA_WORKSPACE_ID: 'ws-1',
        ORCA_OPENCODE_CONFIG_DIR: '/tmp/orca-opencode',
        OPENCODE_CONFIG_DIR: '/tmp/orca-opencode',
        ORCA_OPENCODE_SOURCE_CONFIG_DIR: '/Users/alice/.config/opencode'
      },
      'darwin'
    )

    expect(env.HOME).toBe('/Users/alice')
    expect(env.PATH).toBe('/usr/local/bin:/usr/bin:/bin')
    expect(env.MY_USER_SECRET).toBe('keep-user-env')
    expect(env.OPENCODE_CONFIG_DIR).toBe('/Users/alice/.config/opencode')

    for (const key of [
      'ORCA_AGENT_SESSION_ID',
      'ORCA_AGENT_LAUNCH_TOKEN',
      'ORCA_AGENT_HOOK_PORT',
      'ORCA_AGENT_HOOK_TOKEN',
      'ORCA_AGENT_HOOK_ENDPOINT',
      'ORCA_BOT_TOOLS_TOKEN',
      'ORCA_MCP_TOKEN',
      'CODEX_HOME',
      'CLAUDE_CONFIG_DIR',
      'PI_NO_PTY',
      'CLAUDECODE',
      'CODEX_THREAD_ID',
      'ORCA_WORKSPACE_ID',
      'ORCA_OPENCODE_CONFIG_DIR',
      'ORCA_OPENCODE_SOURCE_CONFIG_DIR'
    ]) {
      expect(env[key]).toBeUndefined()
    }
  })

  it('includes the required isolation keys in HUMAN_BASH_ENV_KEYS_TO_DELETE', () => {
    expect(HUMAN_BASH_ENV_KEYS_TO_DELETE).toEqual(
      expect.arrayContaining([
        'ORCA_AGENT_SESSION_ID',
        'ORCA_AGENT_LAUNCH_TOKEN',
        'CODEX_HOME',
        'CLAUDE_CONFIG_DIR',
        'PI_NO_PTY'
      ])
    )
  })
})

describe('one-shot user-shell launch plan', () => {
  it.skipIf(process.platform === 'win32')(
    'launches <userShell> -c <cmd> on Unix without interactive shell-ready wrappers',
    () => {
      const launch = buildUserBashLaunchPlan({
        cwd: '/tmp',
        command: 'git status && echo done',
        shellOverride: '/bin/sh',
        baseEnv: {
          HOME: '/Users/alice',
          PATH: '/usr/bin:/bin',
          SHELL: '/bin/sh',
          ORCA_AGENT_SESSION_ID: 'agent-1',
          ORCA_AGENT_LAUNCH_TOKEN: 'secret',
          ZDOTDIR: '/Users/alice/.config/zsh'
        }
      })

      expect(launch.shell).toBe('/bin/sh')
      expect(launch.shellArgs).toEqual(['-c', 'git status && echo done'])
      expect(launch.plan.startupCommandDeliveredInShellArgs).toBe(true)
      expect(launch.env.ORCA_SHELL_FEATURES).toBeUndefined()
      expect(launch.env.ORCA_AGENT_SESSION_ID).toBeUndefined()
      expect(launch.env.ORCA_AGENT_LAUNCH_TOKEN).toBeUndefined()
      expect(launch.env.ZDOTDIR).toBe('/Users/alice/.config/zsh')
    }
  )

  it('uses PowerShell -Command without -NoExit on Windows', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const spawn: PtySubprocessOptions = {
      sessionId: 'pane',
      cols: 100,
      rows: 30,
      cwd: 'C:\\repo',
      shellOverride: 'powershell.exe',
      oneShotCommand: 'Get-ChildItem'
    }
    const env = createDaemonPtyEnvironment(spawn)
    const plan = createPtyShellLaunchPlan(spawn, env)

    expect(plan.shellPath.toLowerCase()).toContain('powershell')
    expect(plan.shellArgs).toEqual(['-NoLogo', '-Command', 'Get-ChildItem'])
    expect(plan.shellArgs).not.toContain('-NoExit')
    expect(plan.startupCommandDeliveredInShellArgs).toBe(true)
  })

  it('uses Git Bash -lc on Windows', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const spawn: PtySubprocessOptions = {
      sessionId: 'pane',
      cols: 100,
      rows: 30,
      cwd: 'C:\\repo',
      shellOverride: 'C:\\Program Files\\Git\\bin\\bash.exe',
      oneShotCommand: 'git status'
    }
    const env = createDaemonPtyEnvironment(spawn)
    const plan = createPtyShellLaunchPlan(spawn, env)

    expect(plan.shellPath).toBe('C:\\Program Files\\Git\\bin\\bash.exe')
    expect(plan.shellArgs).toEqual(['-lc', 'git status'])
    expect(env.CHERE_INVOKING).toBe('1')
    expect(plan.startupCommandDeliveredInShellArgs).toBe(true)
  })

  it('uses wsl.exe -d <distro> --exec sh -lc on WSL without shell-ready interop env', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    vi.stubEnv('WSLENV', '')
    const spawn: PtySubprocessOptions = {
      sessionId: 'pane',
      cols: 100,
      rows: 30,
      cwd: '\\\\wsl.localhost\\Ubuntu\\home\\alice\\repo',
      oneShotCommand: 'echo $HOME'
    }
    const env = createDaemonPtyEnvironment(spawn)
    const plan = createPtyShellLaunchPlan(spawn, env)

    expect(plan.shellPath).toBe('wsl.exe')
    expect(plan.shellArgs.slice(0, 5)).toEqual(['-d', 'Ubuntu', '--exec', 'sh', '-lc'])
    expect(plan.shellArgs[5]).toContain("cd '/home/alice/repo'")
    expect(plan.shellArgs[5]).toContain('echo $HOME')
    expect(env.ORCA_SHELL_FEATURES).toBeUndefined()
    expect(plan.startupCommandDeliveredInShellArgs).toBe(true)
  })

  it('rejects empty oneShotCommand or combining oneShotCommand with interactive command', () => {
    expect(() =>
      createPtyShellLaunchPlan({ sessionId: 'pane', cols: 80, rows: 24, oneShotCommand: '   ' }, {})
    ).toThrow('oneShotCommand must be a non-empty string')

    expect(() =>
      createPtyShellLaunchPlan(
        { sessionId: 'pane', cols: 80, rows: 24, command: 'claude', oneShotCommand: 'ls' },
        {}
      )
    ).toThrow('oneShotCommand cannot be combined')
  })
})

describe('launchUserBashPty', () => {
  it('resolves taskFolderRoot ?? path and refuses remote workspaces', () => {
    expect(
      resolveUserBashWorkspaceCwd({
        path: '/repo/member',
        taskFolderRoot: '/repo/task-root',
        connectionId: null
      })
    ).toBe('/repo/task-root')

    expect(
      resolveUserBashWorkspaceCwd({
        path: '/repo/plain',
        connectionId: null
      })
    ).toBe('/repo/plain')

    expect(() =>
      resolveUserBashWorkspaceCwd({
        path: '/remote/repo',
        connectionId: 'ssh:host'
      })
    ).toThrow('local workspaces')
  })

  it.skipIf(process.platform === 'win32')(
    'launches a non-surfaced one-shot PTY with clean human env and workspace cwd',
    async () => {
      vi.stubEnv('SHELL', '/bin/sh')
      vi.stubEnv('ORCA_AGENT_LAUNCH_TOKEN', 'secret-token')
      vi.stubEnv('ORCA_AGENT_HOOK_TOKEN', 'hook-secret')

      const createTerminal = vi.fn().mockResolvedValue({
        ptyId: 'pty-123',
        handle: 'handle-456',
        worktreeId: 'ws-1',
        title: null
      })
      const runtime: UserBashPtyLaunchRuntime = {
        resolveTerminalWorkspaceLaunchScope: vi.fn().mockResolvedValue({
          id: 'ws-1',
          path: '/tmp/member',
          taskFolderRoot: '/tmp/task-root',
          connectionId: null
        }),
        createTerminal
      }

      const launched = await launchUserBashPty(runtime, {
        workspaceId: 'ws-1',
        command: 'npm test',
        cols: 100,
        rows: 28
      })

      expect(launched).toEqual({
        ptyId: 'pty-123',
        handle: 'handle-456',
        cwd: '/tmp/task-root',
        shell: '/bin/sh'
      })
      expect(createTerminal).toHaveBeenCalledWith(
        'id:ws-1',
        expect.objectContaining({
          surfaceOwner: false,
          cwd: '/tmp/task-root',
          oneShotCommand: 'npm test',
          initialSize: { cols: 100, rows: 28 },
          envToDelete: [...HUMAN_BASH_ENV_KEYS_TO_DELETE]
        })
      )
      const passedOpts = createTerminal.mock.calls[0]?.[1]
      expect(passedOpts?.env?.ORCA_AGENT_LAUNCH_TOKEN).toBeUndefined()
      expect(passedOpts?.env?.ORCA_AGENT_HOOK_TOKEN).toBeUndefined()
    }
  )
})
