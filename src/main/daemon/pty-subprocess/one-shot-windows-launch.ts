import { win32 as pathWin32 } from 'node:path'
import { isWindowsGitBashShellPath } from '../../pty/shell-startup/git-bash'
import { resolveWindowsPowerShellSpawnChain } from '../../providers/shell-launch/windows/powershell-executable'
import type { WindowsShellSpawnAttempt } from '../../providers/shell-launch/windows/shell-fallback-chain'
import { CMD_EXE_COMMAND_LINE_MAX_CHARS } from '../../providers/shell-launch/windows/shell-args'
import { parseWslPath } from '../../wsl/filesystem/unc-path-access'
import { msysDrivePathToWindows } from '../../../shared/file-access/cross-platform-path'
import { toLinuxPath, toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import { quoteStartupArg } from '../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { buildWslExecArgs } from '../../../shared/shell/wsl/wsl-login-shell-command'
import type { WslSessionContext } from './wsl-session-context'

const WSL_WINDOWS_DRIVE_PATH = /^([A-Za-z]):[/\\]/
const POWERSHELL_LEADING_USING_WORD_RE = /^using\b/i

function assertNoLeadingPowerShellUsing(command: string): void {
  let cursor = 0
  while (cursor < command.length) {
    const rest = command.slice(cursor)
    const ws = /^[ \t\r\n]+/.exec(rest)
    if (ws) {
      cursor += ws[0].length
      continue
    }
    if (rest.startsWith('<#')) {
      const end = rest.indexOf('#>', 2)
      if (end === -1) {
        return
      }
      cursor += end + 2
      continue
    }
    if (rest.startsWith('#')) {
      const nl = rest.indexOf('\n')
      cursor += nl === -1 ? rest.length : nl + 1
      continue
    }
    if (POWERSHELL_LEADING_USING_WORD_RE.test(rest)) {
      throw new Error(
        'PowerShell one-shot commands do not support leading `using` declarations; invoke a script file instead.'
      )
    }
    return
  }
}

function buildStrictWslCdCommand(cwd: string | null): string {
  if (cwd === null) {
    throw new Error('Cannot resolve WSL working directory for one-shot command')
  }
  const drive = WSL_WINDOWS_DRIVE_PATH.exec(cwd)
  if (!drive) {
    return `cd ${quotePosixShell(cwd)}`
  }
  const letter = drive[1].toLowerCase()
  const defaultPath = toLinuxPath(cwd)
  const tail = defaultPath.slice(`/mnt/${letter}`.length) || '/'
  return (
    `{ orca_drive=$(wslpath -u '${letter.toUpperCase()}:\\' 2>/dev/null) && ` +
    `case "$orca_drive" in /*) ;; *) false ;; esac && cd "\${orca_drive%/}"${quotePosixShell(tail)} 2>/dev/null || ` +
    `cd ${quotePosixShell(defaultPath)} 2>/dev/null || ` +
    `{ echo "Orca could not open the project folder in this WSL distro." >&2; false; }; }`
  )
}

function assertSafeCmdOneShotCommand(command: string): void {
  if (/[\r\n\0]/.test(command)) {
    throw new Error(
      'cmd.exe one-shot commands do not support multiline scripts; switch to PowerShell or Git Bash.'
    )
  }
  if (command.includes('"') || command.endsWith('\\')) {
    throw new Error(
      'cmd.exe one-shot commands do not support double quotes or trailing backslashes due to Windows argv serialization; switch to PowerShell or Git Bash.'
    )
  }
  if (`/C ${command}`.length > CMD_EXE_COMMAND_LINE_MAX_CHARS) {
    throw new Error('cmd.exe one-shot command exceeds the Windows command-line length limit.')
  }
}

export function resolveOneShotWindowsLaunch(
  shellPath: string,
  spawnCwd: string,
  wslCtx: WslSessionContext | undefined,
  oneShotCommand: string,
  env: Record<string, string>,
  getDefaultCwd: () => string
): {
  shellPath: string
  shellArgs: string[]
  spawnCwd: string
  validationCwd: string
  windowsFallbackAttempts: WindowsShellSpawnAttempt[]
} {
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
    nextCwd = getDefaultCwd()
    validationCwd = wsl
      ? spawnCwd
      : posixDistro
        ? toWindowsWslPath(spawnCwd, posixDistro)
        : nativeCwd
    shellArgs = buildWslExecArgs(wsl?.distro ?? wslCtx?.distro, [
      'sh',
      '-lc',
      `${buildStrictWslCdCommand(cd)} && {\n${oneShotCommand}\n}`
    ])
  } else if (isWindowsGitBashShellPath(shellPath)) {
    env.CHERE_INVOKING ??= '1'
    shellArgs = ['-lc', oneShotCommand]
  } else if (base === 'pwsh.exe' || base === 'powershell.exe') {
    assertNoLeadingPowerShellUsing(oneShotCommand)
    const restoreCwd = `try { Set-Location -LiteralPath ${quoteStartupArg(nativeCwd, 'powershell')} -ErrorAction Stop } catch { Write-Error $_; exit 1 }`
    shellArgs = ['-NoLogo', '-Command', `${restoreCwd}\n${oneShotCommand}`]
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
  } else if (base === 'cmd.exe') {
    assertSafeCmdOneShotCommand(oneShotCommand)
    shellArgs = ['/C', oneShotCommand]
  } else {
    throw new Error(`Unsupported Windows shell for one-shot command: ${shellPath}`)
  }
  return { shellPath, shellArgs, spawnCwd: nextCwd, validationCwd, windowsFallbackAttempts }
}
