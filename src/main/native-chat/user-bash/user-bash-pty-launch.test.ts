/* oxlint-disable typescript/consistent-type-assertions -- SAFETY: test doubles supply only the fields the code under test reads. */
import { execFileSync } from 'node:child_process'
import * as nodeOs from 'node:os'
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

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof nodeOs>()
  return {
    ...actual,
    homedir: vi.fn(() => actual.homedir())
  }
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('buildHumanBashEnvironment', () => {
  it('uses an allowlist for human shell vars and drops Orca tokens, OMP/agent overlays, and secrets', () => {
    const env = buildHumanBashEnvironment(
      {
        HOME: '/Users/alice',
        USER: 'alice',
        LOGNAME: 'alice',
        SHELL: '/bin/zsh',
        PATH: '/usr/local/bin:/usr/bin:/bin',
        LANG: 'en_US.UTF-8',
        LC_ALL: 'en_US.UTF-8',
        LC_CTYPE: 'UTF-8',
        TERM: 'xterm-256color',
        TMPDIR: '/var/folders/tmp',
        DISPLAY: ':0',
        WAYLAND_DISPLAY: 'wayland-0',
        SSH_AUTH_SOCK: '/tmp/ssh-agent.sock',
        DBUS_SESSION_BUS_ADDRESS: 'disabled:',
        MY_USER_SECRET: 'drop-non-allowlisted-secret',
        GITHUB_TOKEN: 'ghp_secret',
        PROJECT_RUNTIME_URL: 'https://internal.example',
        ORCA_GITEA_TOKEN: 'gitea-secret',
        ORCA_AGENT_SESSION_ID: 'agent-1',
        ORCA_AGENT_LAUNCH_TOKEN: 'launch-secret',
        ORCA_AGENT_HOOK_PORT: '43111',
        ORCA_AGENT_HOOK_TOKEN: 'hook-secret',
        ORCA_AGENT_HOOK_ENDPOINT: '/tmp/hook.sock',
        ORCA_AGENT_HOOK_NODE: '/path/to/node',
        ORCA_BOT_TOOLS_TOKEN: 'bot-secret',
        ORCA_MCP_TOKEN: 'mcp-secret',
        ORCA_OMP_FRESH_CONFIG: '/tmp/omp-fresh.yml',
        ORCA_OMP_SOURCE_AGENT_DIR: '/Users/alice/.omp',
        OMP_AGENT_DIR: '/tmp/orca-omp-overlay',
        PI_CODING_AGENT_DIR: '/tmp/orca-pi-overlay',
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

    expect(env).toEqual({
      HOME: '/Users/alice',
      USER: 'alice',
      LOGNAME: 'alice',
      SHELL: '/bin/zsh',
      PATH: '/usr/local/bin:/usr/bin:/bin',
      LANG: 'en_US.UTF-8',
      LC_ALL: 'en_US.UTF-8',
      LC_CTYPE: 'UTF-8',
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      TMPDIR: '/var/folders/tmp',
      DISPLAY: ':0',
      WAYLAND_DISPLAY: 'wayland-0',
      SSH_AUTH_SOCK: '/tmp/ssh-agent.sock'
    })
  })

  it('keeps standard Windows system/user shell vars while dropping Orca and secret vars', () => {
    const env = buildHumanBashEnvironment(
      {
        SystemRoot: 'C:\\Windows',
        ComSpec: 'C:\\Windows\\System32\\cmd.exe',
        Path: 'C:\\Windows\\System32',
        USERPROFILE: 'C:\\Users\\alice',
        APPDATA: 'C:\\Users\\alice\\AppData\\Roaming',
        ORCA_GITEA_TOKEN: 'gitea-secret',
        ORCA_AGENT_HOOK_NODE: 'C:\\Orca\\node.exe',
        OMP_AGENT_DIR: 'C:\\temp\\omp',
        AWS_SECRET_ACCESS_KEY: 'secret'
      },
      'win32'
    )

    expect(env).toEqual({
      SystemRoot: 'C:\\Windows',
      ComSpec: 'C:\\Windows\\System32\\cmd.exe',
      Path: 'C:\\Windows\\System32',
      USERPROFILE: 'C:\\Users\\alice',
      APPDATA: 'C:\\Users\\alice\\AppData\\Roaming',
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      LANG: 'en_US.UTF-8'
    })
  })

  it('restores or omits managed OpenCode/Devin XDG_DATA_HOME and XDG_STATE_HOME overlays', () => {
    const withOriginal = buildHumanBashEnvironment(
      {
        HOME: '/Users/alice',
        PATH: '/usr/bin:/bin',
        XDG_DATA_HOME: '/tmp/orca-managed-opencode/data',
        XDG_STATE_HOME: '/tmp/orca-managed-opencode/state',
        ORCA_DATA_ACCOUNT_PROVIDER: 'opencode',
        ORCA_DATA_ACCOUNT_DATA_HOME: '/tmp/orca-managed-opencode/data',
        ORCA_DATA_ACCOUNT_STATE_HOME: '/tmp/orca-managed-opencode/state',
        ORCA_DATA_ACCOUNT_ORIGINAL_ENV: JSON.stringify({
          XDG_DATA_HOME: '/Users/alice/.local/share',
          XDG_STATE_HOME: null,
          OPENCODE_AUTH_CONTENT: null,
          OPENCODE_DB: null
        }),
        OPENCODE_AUTH_CONTENT: '',
        OPENCODE_DB: 'opencode.db'
      },
      'darwin'
    )

    expect(withOriginal.XDG_DATA_HOME).toBe('/Users/alice/.local/share')
    expect(withOriginal.XDG_STATE_HOME).toBeUndefined()
    expect(withOriginal.ORCA_DATA_ACCOUNT_PROVIDER).toBeUndefined()
    expect(withOriginal.ORCA_DATA_ACCOUNT_DATA_HOME).toBeUndefined()
    expect(withOriginal.OPENCODE_DB).toBeUndefined()

    const withoutSnapshot = buildHumanBashEnvironment(
      {
        HOME: '/Users/alice',
        PATH: '/usr/bin:/bin',
        XDG_DATA_HOME: '/tmp/orca-managed-devin/data',
        XDG_STATE_HOME: '/tmp/orca-managed-devin/state',
        ORCA_DATA_ACCOUNT_PROVIDER: 'devin',
        ORCA_DATA_ACCOUNT_DATA_HOME: '/tmp/orca-managed-devin/data',
        ORCA_DATA_ACCOUNT_STATE_HOME: '/tmp/orca-managed-devin/state'
      },
      'darwin'
    )

    expect(withoutSnapshot.XDG_DATA_HOME).toBeUndefined()
    expect(withoutSnapshot.XDG_STATE_HOME).toBeUndefined()

    const winMixedCase = buildHumanBashEnvironment(
      {
        USERPROFILE: 'C:\\Users\\alice',
        Path: 'C:\\Windows\\System32',
        Xdg_Data_Home: 'C:\\orca-managed\\opencode\\data',
        xdg_state_home: 'C:\\orca-managed\\opencode\\state',
        Orca_Data_Account_Provider: 'opencode',
        orca_data_account_data_home: 'C:\\orca-managed\\opencode\\data',
        Orca_Data_Account_State_Home: 'C:\\orca-managed\\opencode\\state',
        orca_data_account_original_env: JSON.stringify({
          XDG_DATA_HOME: 'C:\\Users\\alice\\AppData\\Local\\xdg-data',
          XDG_STATE_HOME: null,
          OPENCODE_AUTH_CONTENT: null,
          OPENCODE_DB: null
        })
      },
      'win32'
    )

    expect(winMixedCase.XDG_DATA_HOME).toBe('C:\\Users\\alice\\AppData\\Local\\xdg-data')
    expect(winMixedCase.Xdg_Data_Home).toBeUndefined()
    expect(winMixedCase.XDG_STATE_HOME).toBeUndefined()
    expect(winMixedCase.xdg_state_home).toBeUndefined()
    expect(winMixedCase.Orca_Data_Account_Provider).toBeUndefined()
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

  it('uses PowerShell -Command without -NoExit and restores cwd before running on Windows', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const spawn: PtySubprocessOptions = {
      sessionId: 'pane',
      cols: 100,
      rows: 30,
      cwd: "C:\\alice's repo",
      shellOverride: 'powershell.exe',
      oneShotCommand: 'Get-ChildItem'
    }
    const env = createDaemonPtyEnvironment(spawn)
    const plan = createPtyShellLaunchPlan(spawn, env)

    expect(plan.shellPath.toLowerCase()).toContain('powershell')
    expect(plan.shellArgs.slice(0, 2)).toEqual(['-NoLogo', '-Command'])
    expect(plan.shellArgs[2]).toBe(
      "try { Set-Location -LiteralPath 'C:\\alice''s repo' -ErrorAction Stop } catch { Write-Error $_; exit 1 }\nGet-ChildItem"
    )
    expect(plan.shellArgs).not.toContain('-NoExit')
    expect(plan.startupCommandDeliveredInShellArgs).toBe(true)

    for (const usingScript of [
      "  # comment\nUSING namespace System.IO\n[Path]::GetFileName('a/b')",
      "using assembly 'C:\\libs;v1\\Foo.dll'\nGet-Location"
    ]) {
      expect(() =>
        createPtyShellLaunchPlan(
          {
            sessionId: 'pane',
            cols: 100,
            rows: 30,
            cwd: 'C:\\repo',
            shellOverride: 'pwsh.exe',
            oneShotCommand: usingScript,
            isolateEnvironment: true
          },
          createDaemonPtyEnvironment({
            sessionId: 'pane',
            cols: 100,
            rows: 30,
            isolateEnvironment: true
          })
        )
      ).toThrow(/do not support leading `using` declarations/)
    }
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

  it('uses wsl.exe -d <distro> --exec sh -lc and only runs command after a successful cd', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    vi.stubEnv('WSLENV', '')
    const spawn: PtySubprocessOptions = {
      sessionId: 'pane',
      cols: 100,
      rows: 30,
      cwd: '\\\\wsl.localhost\\Ubuntu\\home\\alice\\repo',
      oneShotCommand: 'echo $HOME',
      isolateEnvironment: true
    }
    const env = createDaemonPtyEnvironment(spawn)
    const plan = createPtyShellLaunchPlan(spawn, env)

    expect(plan.shellPath).toBe('wsl.exe')
    expect(plan.shellArgs.slice(0, 5)).toEqual(['-d', 'Ubuntu', '--exec', 'sh', '-lc'])
    expect(plan.shellArgs[5]).toBe("cd '/home/alice/repo' && {\necho $HOME\n}")
    expect(env.ORCA_SHELL_FEATURES).toBeUndefined()
    expect(plan.startupCommandDeliveredInShellArgs).toBe(true)

    const drivePlan = createPtyShellLaunchPlan(
      {
        sessionId: 'pane',
        cols: 100,
        rows: 30,
        cwd: 'C:\\repo',
        shellOverride: 'wsl.exe',
        terminalWindowsWslDistro: 'Ubuntu',
        oneShotCommand: 'rm -rf build',
        isolateEnvironment: true
      },
      createDaemonPtyEnvironment({
        sessionId: 'pane',
        cols: 100,
        rows: 30,
        isolateEnvironment: true
      })
    )
    expect(drivePlan.shellPath).toBe('wsl.exe')
    expect(drivePlan.shellArgs.slice(0, 5)).toEqual(['-d', 'Ubuntu', '--exec', 'sh', '-lc'])
    expect(drivePlan.shellArgs[5]).toContain('&& {\nrm -rf build\n}')
    expect(drivePlan.shellArgs[5]).not.toContain('cd "$HOME"')
    expect(drivePlan.shellArgs[5]).not.toContain('cd /')
  })

  it.skipIf(process.platform === 'win32')(
    'aborts the WSL one-shot compound script when cd fails instead of running in fallback dir',
    () => {
      vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
      const plan = createPtyShellLaunchPlan(
        {
          sessionId: 'pane',
          cols: 100,
          rows: 30,
          cwd: '\\\\wsl.localhost\\Ubuntu\\nonexistent\\orca-wsl-cd-guard-dir',
          oneShotCommand: 'echo RAN_FIRST\necho RAN_SECOND',
          isolateEnvironment: true
        },
        createDaemonPtyEnvironment({
          sessionId: 'pane',
          cols: 100,
          rows: 30,
          isolateEnvironment: true
        })
      )
      const script = plan.shellArgs[5]!
      let stdout = ''
      let failed = false
      try {
        stdout = execFileSync('/bin/sh', ['-c', script], { encoding: 'utf8', stdio: 'pipe' })
      } catch (err) {
        failed = true
        const execErr = err as { stdout?: string }
        stdout = execErr.stdout ?? ''
      }
      expect(failed).toBe(true)
      expect(stdout).toBe('')
    }
  )

  it('allows safe cmd.exe /C one-shot commands and refuses quoted or multiline scripts', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const safePlan = createPtyShellLaunchPlan(
      {
        sessionId: 'pane',
        cols: 100,
        rows: 30,
        cwd: 'C:\\repo',
        shellOverride: 'C:\\Windows\\System32\\cmd.exe',
        oneShotCommand: 'git status && echo done',
        isolateEnvironment: true
      },
      createDaemonPtyEnvironment({
        sessionId: 'pane',
        cols: 100,
        rows: 30,
        isolateEnvironment: true
      })
    )
    expect(safePlan.shellArgs).toEqual(['/C', 'git status && echo done'])

    for (const unsafeCommand of [
      'echo "quoted text"',
      'echo line1\necho line2',
      'echo line1\recho line2',
      'dir C:\\'
    ]) {
      expect(() =>
        createPtyShellLaunchPlan(
          {
            sessionId: 'pane',
            cols: 100,
            rows: 30,
            cwd: 'C:\\repo',
            shellOverride: 'C:\\Windows\\System32\\cmd.exe',
            oneShotCommand: unsafeCommand,
            isolateEnvironment: true
          },
          {}
        )
      ).toThrow(/cmd\.exe one-shot commands do not support/)
    }
  })

  it.skipIf(process.platform === 'win32')(
    'resolves home lazily so existing Unix launches with an explicit valid cwd stay unchanged',
    () => {
      vi.stubEnv('HOME', '/')
      vi.mocked(nodeOs.homedir).mockReturnValue('/')
      vi.spyOn(console, 'error').mockImplementation(() => {})

      const existingLaunch = createPtyShellLaunchPlan(
        {
          sessionId: 'pane',
          cols: 80,
          rows: 24,
          cwd: '/tmp',
          shellOverride: '/bin/sh'
        },
        { SHELL: '/bin/sh' }
      )
      expect(existingLaunch.spawnCwd).toBe('/tmp')
      expect(existingLaunch.validationCwd).toBe('/tmp')
      expect(existingLaunch.shellPath).toBe('/bin/sh')

      expect(() =>
        createPtyShellLaunchPlan(
          {
            sessionId: 'pane',
            cols: 80,
            rows: 24,
            shellOverride: '/bin/sh'
          },
          { SHELL: '/bin/sh' }
        )
      ).toThrow('No safe default working directory')
    }
  )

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
        shell: '/bin/sh',
        status: 'running'
      })
      expect(createTerminal).toHaveBeenCalledWith(
        'id:ws-1',
        expect.objectContaining({
          surfaceOwner: false,
          deferMobileSessionPublish: true,
          cwd: '/tmp/task-root',
          oneShotCommand: 'npm test',
          isolateEnvironment: true,
          initialSize: { cols: 100, rows: 28 },
          envToDelete: [...HUMAN_BASH_ENV_KEYS_TO_DELETE]
        })
      )
      const passedOpts = createTerminal.mock.calls[0]?.[1]
      expect(passedOpts?.env?.ORCA_AGENT_LAUNCH_TOKEN).toBeUndefined()
      expect(passedOpts?.env?.ORCA_AGENT_HOOK_TOKEN).toBeUndefined()
    }
  )

  it.skipIf(process.platform === 'win32')(
    'stops the pre-allocated capture pty when createTerminal rejects after spawn',
    async () => {
      vi.stubEnv('SHELL', '/bin/sh')
      const stopped: string[] = []
      const createTerminal = vi.fn().mockRejectedValue(new Error('reveal failed'))
      const runtime: UserBashPtyLaunchRuntime = {
        resolveTerminalWorkspaceLaunchScope: vi.fn().mockResolvedValue({
          id: 'ws-1',
          path: '/tmp/plain',
          connectionId: null
        }),
        createTerminal,
        stopUnrecordedUserBashPty: async (ptyId) => {
          stopped.push(ptyId)
          return true
        }
      }

      await expect(
        launchUserBashPty(runtime, { workspaceId: 'ws-1', command: 'echo hi' })
      ).rejects.toThrow('reveal failed')

      expect(stopped).toHaveLength(1)
      expect(stopped[0]).toMatch(/^orca-user-bash-/)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'stops the capture pty when createTerminal resolves without a ptyId',
    async () => {
      vi.stubEnv('SHELL', '/bin/sh')
      const stopped: string[] = []
      const runtime: UserBashPtyLaunchRuntime = {
        resolveTerminalWorkspaceLaunchScope: vi.fn().mockResolvedValue({
          id: 'ws-1',
          path: '/tmp/plain',
          connectionId: null
        }),
        createTerminal: vi.fn().mockResolvedValue({ handle: 'handle-orphan' }),
        stopUnrecordedUserBashPty: async (ptyId) => {
          stopped.push(ptyId)
          return true
        }
      }

      await expect(
        launchUserBashPty(runtime, { workspaceId: 'ws-1', command: 'echo hi' })
      ).rejects.toThrow('did not return a ptyId')

      expect(stopped).toHaveLength(1)
      expect(stopped[0]).toMatch(/^orca-user-bash-/)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'returns completed status, exit code, and snapshot when an early-exited one-shot finishes before reply',
    async () => {
      vi.stubEnv('SHELL', '/bin/sh')
      const createTerminal = vi.fn().mockResolvedValue({
        ptyId: 'pty-fast',
        handle: 'handle-fast',
        exitedBeforeSpawnReply: true,
        exitCode: 12,
        snapshot: 'line-1\r\nline-2\r\n',
        snapshotCols: 80,
        snapshotRows: 24,
        isAlternateScreen: false
      })
      const runtime: UserBashPtyLaunchRuntime = {
        resolveTerminalWorkspaceLaunchScope: vi.fn().mockResolvedValue({
          id: 'ws-1',
          path: '/tmp/plain',
          connectionId: null
        }),
        createTerminal
      }

      const launched = await launchUserBashPty(runtime, {
        workspaceId: 'ws-1',
        command: 'echo hi && exit 12'
      })

      expect(launched).toEqual({
        ptyId: 'pty-fast',
        handle: 'handle-fast',
        cwd: '/tmp/plain',
        shell: '/bin/sh',
        status: 'completed',
        exitedBeforeSpawnReply: true,
        exitCode: 12,
        snapshot: 'line-1\r\nline-2\r\n',
        snapshotCols: 80,
        snapshotRows: 24,
        isAlternateScreen: false
      })
    }
  )
})
