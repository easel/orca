import { win32 as pathWin32 } from 'node:path'
import {
  isWindowsGitBashShellPath,
  resolveWindowsGitBashShellPath
} from '../../pty/shell-startup/git-bash'
import {
  isHostCodexHomeForWsl,
  isWslCodexHomeForHost
} from '../../pty/shell-startup/codex-home-wsl-env'
import { addOrcaWslInteropEnv } from '../../pty/shell-startup/wsl-orca-env'
import { seedStartupPromptSuppressionEnv } from '../../pty/shell-startup/shell-startup-prompt-suppression-env'
import {
  resolveSafePtyDefaultCwd,
  assertSafeAgentStartupCwd
} from '../../providers/working-directory/default-cwd'
import {
  resolveWindowsPowerShellLaunch,
  resolveWindowsPowerShellSpawnChain
} from '../../providers/shell-launch/windows/powershell-executable'
import {
  buildWindowsPowerShellSpawnAttempts,
  type WindowsShellSpawnAttempt
} from '../../providers/shell-launch/windows/shell-fallback-chain'
import {
  ORCA_CODEX_LAUNCH_PREFLIGHT_CMD_QUOTE_ENV,
  resolveWindowsShellLaunchArgs,
  type WindowsShellLaunchArgs
} from '../../providers/shell-launch/windows/shell-args'
import { resolveUnixShellPath } from '../../providers/local-pty/local-pty-executable-spawn'
import { selectShellStartupFeatures } from '../../pty/shell-startup/shell-startup-features'
import { parseWslPath } from '../../wsl/filesystem/unc-path-access'
import { msysDrivePathToWindows } from '../../../shared/file-access/cross-platform-path'
import { toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import { buildWslExecArgs } from '../../../shared/shell/wsl/wsl-login-shell-command'
import { buildWslPaneCdCommand } from '../../providers/shell-launch/windows/wsl-pane-cd-command'
import { addTerminalHandleToWslEnv, addWslEnvKeys } from '../../../shared/shell/wsl/wsl-env'
import {
  recognizeAgentProcessFromCommandLine,
  type RecognizedAgentProcess
} from '../../../shared/agent-status/process/agent-process-recognition'
import { ORCA_HERMES_STARTUP_QUERY_ENV } from '../../../shared/agent-launch/startup/hermes-startup-query'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV
} from '../../../shared/agent-accounts/claude/claude-profile-routing'
import { isWindowsGitBashShell } from '../../../shared/shell/launch/windows-terminal-shell'
import {
  addWslShellReadyFeatureEnv,
  getShellLaunchConfig,
  resolvePtyShellPath
} from '../shell-readiness/shell-ready'
import { resolveWslSessionContext } from './wsl-session-context'
import { finalizeDaemonPtyEnvironment, rescrubDaemonPtyEnvironment } from './spawn-environment'
import type { PtySubprocessOptions } from './pty-subprocess'

export type PtyShellLaunchPlan = {
  shellPath: string
  shellArgs: string[]
  spawnCwd: string
  validationCwd: string
  startupCommandDeliveredInShellArgs: boolean
  windowsFallbackAttempts: WindowsShellSpawnAttempt[]
  startupAgentRecognition: RecognizedAgentProcess | null
}

function resolveOneShotWindowsLaunch(
  shellPath: string,
  spawnCwd: string,
  wslCtx: ReturnType<typeof resolveWslSessionContext>,
  oneShotCommand: string,
  env: Record<string, string>
) {
  const nativeCwd = msysDrivePathToWindows(spawnCwd)
  const base = pathWin32.basename(shellPath).toLowerCase()
  let shellArgs: string[]
  let nextCwd = nativeCwd
  let validationCwd = nativeCwd
  const windowsFallbackAttempts: WindowsShellSpawnAttempt[] = []
  if (base === 'wsl.exe') {
    const wsl = parseWslPath(spawnCwd)
    const posixDistro =
      !wsl && spawnCwd.startsWith('/') && wslCtx?.treatPosixCwdAsWsl ? wslCtx.distro : undefined
    const cd =
      wsl?.linuxPath ??
      (posixDistro
        ? spawnCwd
        : /^[A-Za-z]:$/.test(nativeCwd)
          ? `${nativeCwd}\\`
          : /^[A-Za-z]:[/\\]/.test(nativeCwd)
            ? nativeCwd
            : null)
    nextCwd = resolveSafePtyDefaultCwd()
    validationCwd = wsl
      ? spawnCwd
      : posixDistro
        ? toWindowsWslPath(spawnCwd, posixDistro)
        : nativeCwd
    shellArgs = buildWslExecArgs(wsl?.distro ?? wslCtx?.distro, [
      'sh',
      '-lc',
      `${buildWslPaneCdCommand(cd)}\n${oneShotCommand}`
    ])
  } else if (isWindowsGitBashShellPath(shellPath)) {
    env.CHERE_INVOKING ??= '1'
    shellArgs = ['-lc', oneShotCommand]
  } else if (base === 'pwsh.exe' || base === 'powershell.exe') {
    shellArgs = ['-NoLogo', '-Command', oneShotCommand]
    for (const c of resolveWindowsPowerShellSpawnChain(shellPath, { env })) {
      if (['pwsh.exe', 'powershell.exe'].includes(pathWin32.basename(c).toLowerCase())) {
        windowsFallbackAttempts.push({
          shellPath: c,
          shellArgs,
          effectiveCwd: nativeCwd,
          validationCwd: nativeCwd,
          startupCommandDeliveredInShellArgs: true
        })
      }
    }
    shellPath = windowsFallbackAttempts[0]?.shellPath ?? shellPath
  } else {
    shellArgs = ['/C', oneShotCommand]
  }
  return { shellPath, shellArgs, spawnCwd: nextCwd, validationCwd, windowsFallbackAttempts }
}

export function createPtyShellLaunchPlan(
  opts: PtySubprocessOptions,
  env: Record<string, string>
): PtyShellLaunchPlan {
  const oneShotCommand = opts.oneShotCommand
  if (oneShotCommand !== undefined && !oneShotCommand.trim()) {
    throw new Error('oneShotCommand must be a non-empty string')
  }
  if (
    oneShotCommand !== undefined &&
    (opts.command !== undefined || opts.launchAgent !== undefined)
  ) {
    throw new Error('oneShotCommand cannot be combined with command or launchAgent')
  }
  const hasCommand = Boolean(opts.command)
  const defaultCwd = resolveSafePtyDefaultCwd()
  const wsl = resolveWslSessionContext(opts)
  let shellPath = wsl ? 'wsl.exe' : opts.shellOverride || resolvePtyShellPath(env)
  let shellArgs: string[] = []
  let startupCommandDeliveredInShellArgs = false
  let windowsFallbackAttempts: WindowsShellSpawnAttempt[] = []
  const startupAgentRecognition = recognizeAgentProcessFromCommandLine(opts.command)
  const requestedCwd = opts.cwd || defaultCwd
  if (opts.command && startupAgentRecognition) {
    assertSafeAgentStartupCwd(requestedCwd, opts.command, {
      allowExplicitWindowsDriveRoot: Boolean(opts.cwd?.trim())
    })
  }
  let spawnCwd = requestedCwd
  let validationCwd = spawnCwd

  if (process.platform === 'win32') {
    const resolvedGitBashPath = resolveWindowsGitBashShellPath(shellPath)
    const shouldResolvePowerShellFamily =
      opts.terminalWindowsPowerShellImplementation !== undefined ||
      pathWin32.basename(shellPath) === shellPath
    if (resolvedGitBashPath) {
      shellPath = resolvedGitBashPath
    } else if (isWindowsGitBashShell(shellPath)) {
      shellPath = 'powershell.exe'
    } else {
      shellPath = shouldResolvePowerShellFamily
        ? (resolveWindowsPowerShellLaunch(shellPath, opts.terminalWindowsPowerShellImplementation, {
            env
          }) ?? shellPath)
        : shellPath
    }
    if (oneShotCommand !== undefined) {
      const r = resolveOneShotWindowsLaunch(shellPath, spawnCwd, wsl, oneShotCommand, env)
      finalizeDaemonPtyEnvironment(env, opts.env, opts.envToDelete)
      return { ...r, startupCommandDeliveredInShellArgs: true, startupAgentRecognition }
    }
    const applyResolved = (r: WindowsShellLaunchArgs & { shellPath?: string }) =>
      ({ shellPath, shellArgs, spawnCwd, validationCwd, startupCommandDeliveredInShellArgs } = {
        shellPath,
        ...r,
        spawnCwd: r.effectiveCwd,
        startupCommandDeliveredInShellArgs: r.startupCommandDeliveredInShellArgs === true
      })
    if (
      pathWin32.basename(shellPath).toLowerCase() === 'cmd.exe' &&
      env.ORCA_CODEX_LAUNCH_PREFLIGHT
    ) {
      env[ORCA_CODEX_LAUNCH_PREFLIGHT_CMD_QUOTE_ENV] = '"'
    }
    const winArgs = (c: string, ctx: Parameters<typeof resolveWindowsShellLaunchArgs>[3]) =>
      resolveWindowsShellLaunchArgs(
        shellPath,
        c,
        defaultCwd,
        ctx,
        opts.command,
        env.ORCA_CODEX_LAUNCH_PREFLIGHT
      )
    windowsFallbackAttempts = buildWindowsPowerShellSpawnAttempts({
      shellPath,
      cwd: spawnCwd,
      defaultCwd,
      wslContext: wsl,
      startupCommand: opts.command,
      resolveOptions: { env }
    })
    applyResolved(windowsFallbackAttempts[0] ?? winArgs(spawnCwd, wsl))
    if (isWindowsGitBashShellPath(shellPath)) {
      env.CHERE_INVOKING ??= '1'
    }
    const codexHomeWslInfo = env.CODEX_HOME ? parseWslPath(env.CODEX_HOME) : null
    if (pathWin32.basename(shellPath).toLowerCase() === 'wsl.exe') {
      if (codexHomeWslInfo) {
        const launchWslDistro = wsl?.distro
        if (launchWslDistro && launchWslDistro !== codexHomeWslInfo.distro) {
          delete env.CODEX_HOME
          delete env.ORCA_CODEX_HOME
        } else {
          env.CODEX_HOME = codexHomeWslInfo.linuxPath
          env.ORCA_CODEX_HOME = codexHomeWslInfo.linuxPath
          addWslEnvKeys(env, ['CODEX_HOME', 'ORCA_CODEX_HOME'])
          if (!launchWslDistro) {
            applyResolved(winArgs(requestedCwd, { distro: codexHomeWslInfo.distro }))
          }
        }
      } else if (isHostCodexHomeForWsl(env.CODEX_HOME)) {
        delete env.CODEX_HOME
        delete env.ORCA_CODEX_HOME
      } else if (env.CODEX_HOME) {
        addWslEnvKeys(env, ['CODEX_HOME', 'ORCA_CODEX_HOME'])
      }
      const addIf = (cond: unknown, keys: string[]) => (cond ? addWslEnvKeys(env, keys) : undefined)
      addIf(env.CLAUDE_CONFIG_DIR, ['CLAUDE_CONFIG_DIR'])
      addIf(env[CLAUDE_PROFILE_POINTER_ENV], [
        CLAUDE_PROFILE_POINTER_ENV,
        CLAUDE_INJECTED_CONFIG_DIR_ENV
      ])
      addIf(env[ORCA_HERMES_STARTUP_QUERY_ENV] !== undefined, [ORCA_HERMES_STARTUP_QUERY_ENV])
      addIf(opts.env?.KITTY_WINDOW_ID !== undefined && env.KITTY_WINDOW_ID !== undefined, [
        'KITTY_WINDOW_ID/u'
      ])
      addOrcaWslInteropEnv(env)
      addWslShellReadyFeatureEnv(env, hasCommand)
    } else if (codexHomeWslInfo || isWslCodexHomeForHost(env.CODEX_HOME)) {
      delete env.CODEX_HOME
      delete env.ORCA_CODEX_HOME
    }
    addTerminalHandleToWslEnv(env)
  } else {
    rescrubDaemonPtyEnvironment(env, opts)
    const preferredShellPath = shellPath
    shellPath = resolveUnixShellPath(shellPath)
    if (shellPath !== preferredShellPath) {
      env.SHELL = shellPath
      console.warn(
        `[daemon/pty] Preferred shell "${preferredShellPath}" is unavailable, fell back to "${shellPath}"`
      )
    }
    delete env.ORCA_SHELL_FEATURES
    if (oneShotCommand !== undefined) {
      shellArgs = ['-c', oneShotCommand]
      startupCommandDeliveredInShellArgs = true
    } else {
      const userShellArgs = !opts.command && !opts.launchAgent ? opts.terminalShellArgs : undefined
      const shellLaunch = getShellLaunchConfig(
        shellPath,
        selectShellStartupFeatures({
          shellPath,
          env,
          hasStartupCommand: hasCommand,
          waitsForShellReady: hasCommand,
          emitsStartupIdentity: hasCommand
        }),
        {
          hasStartupCommand: hasCommand,
          inheritedXdgDataDirs: env.XDG_DATA_DIRS,
          inheritedZdotdir: env.ZDOTDIR,
          shellArgs: userShellArgs
        }
      )
      Object.assign(env, shellLaunch.env)
      shellArgs = userShellArgs ?? shellLaunch.args ?? ['-l']
    }
  }

  if (oneShotCommand === undefined) {
    seedStartupPromptSuppressionEnv(env, {
      hasStartupCommand: hasCommand,
      shellPath,
      envToDelete: opts.envToDelete
    })
  }
  finalizeDaemonPtyEnvironment(env, opts.env, opts.envToDelete)
  return {
    shellPath,
    shellArgs,
    spawnCwd,
    validationCwd,
    startupCommandDeliveredInShellArgs,
    windowsFallbackAttempts,
    startupAgentRecognition
  }
}
