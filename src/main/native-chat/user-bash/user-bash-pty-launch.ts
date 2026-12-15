import { randomUUID } from 'node:crypto'
import { USER_BASH_TERMINAL_ID_PREFIX } from '../../../shared/native-chat/user-bash/user-bash-terminal-id'
import { restoreManagedDataAccountEnvironment } from '../../../shared/agent-launch/environment/managed-data-account-environment'
import {
  BOT_TOOLS_TOKEN_ENV,
  MCP_TOKEN_ENV,
  ORCA_AGENT_SESSION_ID_ENV,
  ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV,
  ORCA_AGENT_SESSION_TOOL_TOKEN_ENV
} from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { PARENT_AGENT_SESSION_STAMP_ENV_KEYS } from '../../../shared/agent-launch/startup/parent-agent-session-env'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV
} from '../../../shared/agent-accounts/claude/claude-profile-routing'
import {
  ORCA_SCRUB_SAFE_LAUNCH_ENV,
  ORCA_SCRUB_SAFE_PANE_ENV
} from '../../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { ORCA_STRUCTURED_SESSION_ENV } from '../../../shared/agent-launch/environment/structured-session-marker'
import { ORCAD_SERVER_LAUNCH_ENV_KEYS } from '../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import type { RuntimeTerminalCreate } from '../../../shared/terminal/runtime/runtime-terminal-create-contract'
import {
  createPtyShellLaunchPlan,
  type PtyShellLaunchPlan
} from '../../daemon/pty-subprocess/shell-launch-plan'
import type { PtySubprocessOptions } from '../../daemon/pty-subprocess/pty-subprocess'
import { removeChromiumDisabledSessionBus } from '../../pty/shell-startup/chromium-session-bus-env'
import type { TerminalCreateOptions } from '../../runtime/terminal/launch/terminal-create-options'

const HUMAN_BASH_ENV_ALLOWLIST_COMMON = new Set(
  (
    'HOME USER LOGNAME SHELL PATH LANG LANGUAGE TERM COLORTERM TMPDIR TMP TEMP TZ ' +
    'DISPLAY WAYLAND_DISPLAY XAUTHORITY DBUS_SESSION_BUS_ADDRESS XDG_RUNTIME_DIR ' +
    'XDG_CONFIG_HOME XDG_DATA_HOME XDG_CACHE_HOME XDG_STATE_HOME XDG_DATA_DIRS ' +
    'XDG_CONFIG_DIRS XDG_SESSION_TYPE XDG_CURRENT_DESKTOP SSH_AUTH_SOCK SSH_AGENT_PID ' +
    'GPG_AGENT_INFO GPG_TTY EDITOR VISUAL PAGER ZDOTDIR __CF_USER_TEXT_ENCODING'
  ).split(' ')
)

const HUMAN_BASH_ENV_ALLOWLIST_WIN32 = new Set(
  (
    'SYSTEMROOT WINDIR COMSPEC PATHEXT OS SYSTEMDRIVE USERPROFILE HOMEDRIVE HOMEPATH ' +
    'USERNAME USERDOMAIN USERDOMAIN_ROAMINGPROFILE COMPUTERNAME APPDATA LOCALAPPDATA ' +
    'PROGRAMDATA ALLUSERSPROFILE PUBLIC PROGRAMFILES PROGRAMFILES(X86) PROGRAMW6432 ' +
    'COMMONPROGRAMFILES COMMONPROGRAMFILES(X86) COMMONPROGRAMW6432 NUMBER_OF_PROCESSORS ' +
    'PROCESSOR_ARCHITECTURE PROCESSOR_IDENTIFIER PROCESSOR_LEVEL PROCESSOR_REVISION PSMODULEPATH'
  ).split(' ')
)

const MANAGED_DATA_ACCOUNT_ENV_KEYS = new Set([
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'OPENCODE_AUTH_CONTENT',
  'OPENCODE_DB',
  'ORCA_DATA_ACCOUNT_PROVIDER',
  'ORCA_DATA_ACCOUNT_DATA_HOME',
  'ORCA_DATA_ACCOUNT_STATE_HOME',
  'ORCA_DATA_ACCOUNT_ORIGINAL_ENV'
])

const LOCALE_ENV_KEY_RE = /^LC_[A-Z0-9_]+$/
const DISALLOWED_HUMAN_BASH_ENV_KEY_RE =
  /^ORCA_|(?:^|_)(?:TOKEN|SECRET|PASSWORD|API_KEY|PRIVATE_KEY|COOKIE|CREDENTIALS?)(?:$|_)/i

export const HUMAN_BASH_ENV_KEYS_TO_DELETE: readonly string[] = [
  ORCA_AGENT_SESSION_ID_ENV,
  ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV,
  ORCA_AGENT_SESSION_TOOL_TOKEN_ENV,
  ORCA_SCRUB_SAFE_LAUNCH_ENV,
  ORCA_SCRUB_SAFE_PANE_ENV,
  BOT_TOOLS_TOKEN_ENV,
  MCP_TOKEN_ENV,
  ORCA_STRUCTURED_SESSION_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  ...PARENT_AGENT_SESSION_STAMP_ENV_KEYS,
  ...ORCAD_SERVER_LAUNCH_ENV_KEYS,
  ...(
    'ORCA_AGENT_LAUNCH_TOKEN ORCA_AGENT_HOOK_PORT ORCA_AGENT_HOOK_TOKEN ORCA_AGENT_HOOK_ENV ' +
    'ORCA_AGENT_HOOK_VERSION ORCA_AGENT_HOOK_TRANSPORT ORCA_AGENT_HOOK_ENDPOINT ' +
    'ORCA_AGENT_HOOK_NODE ORCA_AGENT_HOOK_OPENCODE_TUI ORCA_AGENT_HOOKS_DISABLED ' +
    'ORCA_AGENT_TEAMS_TEAM_ID ORCA_AGENT_TEAMS_SHIM_BIN ORCA_AGENT_TEAMS_SHIM_DIR ' +
    'ORCA_TERMINAL_HANDLE ORCA_PANE_KEY ORCA_TAB_ID ORCA_WORKTREE_ID ORCA_WORKSPACE_ID ' +
    'ORCA_PROJECT_GROUP_ID ORCA_WORKSPACE_ROOT CODEX_HOME ORCA_CODEX_HOME ' +
    'ORCA_CODEX_LAUNCH_PREFLIGHT CLAUDE_CONFIG_DIR ORCA_OPENCODE_CONFIG_DIR ' +
    'ORCA_OPENCODE_SOURCE_CONFIG_DIR PI_NO_PTY ORCA_PI_SOURCE_AGENT_DIR ORCA_PI_PREFILL ' +
    'ORCA_SHELL_FEATURES ORCA_HISTFILE ELECTRON_RUN_AS_NODE BUN_BE_BUN'
  ).split(' ')
]

export type UserBashWorkspaceScope = {
  id: string
  path: string
  taskFolderRoot?: string | null
  connectionId: string | null
}

export type UserBashPtyLaunchRuntime = {
  resolveTerminalWorkspaceLaunchScope: (
    selector: string,
    createdWorktree?: undefined,
    options?: { readOnly?: boolean }
  ) => Promise<UserBashWorkspaceScope>
  createTerminal: (
    selector: string,
    opts: TerminalCreateOptions
  ) => Promise<Pick<RuntimeTerminalCreate, 'ptyId' | 'handle'> & Partial<RuntimeTerminalCreate>>
}

export type UserBashLaunchPlan = {
  shell: string
  shellArgs: string[]
  cwd: string
  validationCwd: string
  env: Record<string, string>
  plan: PtyShellLaunchPlan
}

type LaunchUserBashPtyBase = {
  ptyId: string
  handle: string
  cwd: string
  shell: string
}

export type LaunchUserBashPtyResult =
  | (LaunchUserBashPtyBase & { status: 'running' })
  | (LaunchUserBashPtyBase & {
      status: 'completed'
      exitedBeforeSpawnReply: true
      exitCode: number
      snapshot?: string
      snapshotCols?: number
      snapshotRows?: number
      isAlternateScreen?: boolean
    })

export function isAllowedHumanBashEnvKey(
  key: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (DISALLOWED_HUMAN_BASH_ENV_KEY_RE.test(key)) {
    return false
  }
  if (platform === 'win32') {
    const upper = key.toUpperCase()
    return (
      HUMAN_BASH_ENV_ALLOWLIST_COMMON.has(upper) ||
      HUMAN_BASH_ENV_ALLOWLIST_WIN32.has(upper) ||
      LOCALE_ENV_KEY_RE.test(upper)
    )
  }
  return HUMAN_BASH_ENV_ALLOWLIST_COMMON.has(key) || LOCALE_ENV_KEY_RE.test(key)
}

function hasEnvKey(env: Record<string, string>, key: string, caseInsensitive: boolean): boolean {
  if (!caseInsensitive) {
    return Object.hasOwn(env, key)
  }
  const upper = key.toUpperCase()
  return Object.keys(env).some((candidate) => candidate.toUpperCase() === upper)
}

/** Builds an allowlist-based human-shell environment without Orca, agent, overlay, or secret vars. */
export function buildHumanBashEnvironment(
  baseEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  const sourceEnv: Record<string, string | undefined> = {}
  const caseInsensitive = platform === 'win32'
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) {
      continue
    }
    const upper = key.toUpperCase()
    const normalizedKey = caseInsensitive && MANAGED_DATA_ACCOUNT_ENV_KEYS.has(upper) ? upper : key
    sourceEnv[normalizedKey] = value
  }
  restoreManagedDataAccountEnvironment(sourceEnv)
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value !== undefined && isAllowedHumanBashEnvKey(key, platform)) {
      env[key] = value
    }
  }
  removeChromiumDisabledSessionBus(env)
  if (!hasEnvKey(env, 'TERM', caseInsensitive)) {
    env.TERM = 'xterm-256color'
  }
  if (!hasEnvKey(env, 'COLORTERM', caseInsensitive)) {
    env.COLORTERM = 'truecolor'
  }
  if (!hasEnvKey(env, 'LANG', caseInsensitive)) {
    env.LANG = 'en_US.UTF-8'
  }
  return env
}

/** Resolves the local workspace root (`taskFolderRoot ?? path`) for one-shot user bash. */
export function resolveUserBashWorkspaceCwd(
  scope: Pick<UserBashWorkspaceScope, 'path' | 'taskFolderRoot' | 'connectionId'>
): string {
  if (scope.connectionId !== null) {
    throw new Error('User bash launch is only supported for local workspaces')
  }
  const cwd = scope.taskFolderRoot ?? scope.path
  if (!cwd.trim()) {
    throw new Error('Workspace has no working directory for user bash launch')
  }
  return cwd
}

/** Builds the pure one-shot user-shell launch plan and isolated human environment. */
export function buildUserBashLaunchPlan(args: {
  cwd: string
  command: string
  cols?: number
  rows?: number
  sessionId?: string
  shellOverride?: string
  terminalWindowsWslDistro?: string | null
  terminalWindowsPowerShellImplementation?: 'auto' | 'powershell.exe' | 'pwsh.exe'
  baseEnv?: NodeJS.ProcessEnv
}): UserBashLaunchPlan {
  if (!args.command.trim()) {
    throw new Error('User bash command must not be empty')
  }
  if (!args.cwd.trim()) {
    throw new Error('User bash cwd must not be empty')
  }
  const env = buildHumanBashEnvironment(args.baseEnv)
  const subprocessOpts: PtySubprocessOptions = {
    sessionId: args.sessionId ?? 'user-bash',
    cols: args.cols ?? 120,
    rows: args.rows ?? 40,
    cwd: args.cwd,
    env: { ...env },
    envToDelete: [...HUMAN_BASH_ENV_KEYS_TO_DELETE],
    oneShotCommand: args.command,
    isolateEnvironment: true,
    ...(args.shellOverride ? { shellOverride: args.shellOverride } : {}),
    ...(args.terminalWindowsWslDistro !== undefined
      ? { terminalWindowsWslDistro: args.terminalWindowsWslDistro }
      : {}),
    ...(args.terminalWindowsPowerShellImplementation !== undefined
      ? { terminalWindowsPowerShellImplementation: args.terminalWindowsPowerShellImplementation }
      : {})
  }
  const plan = createPtyShellLaunchPlan(subprocessOpts, env)
  return {
    shell: plan.shellPath,
    shellArgs: plan.shellArgs,
    cwd: plan.spawnCwd,
    validationCwd: plan.validationCwd,
    env,
    plan
  }
}

/** Launches a docked (`surfaceOwner: false`) one-shot user-shell PTY in the workspace root. */
export async function launchUserBashPty(
  runtime: UserBashPtyLaunchRuntime,
  args: { workspaceId: string; command: string; cols?: number; rows?: number }
): Promise<LaunchUserBashPtyResult> {
  if (!args.workspaceId.trim()) {
    throw new Error('workspaceId must not be empty')
  }
  if (!args.command.trim()) {
    throw new Error('User bash command must not be empty')
  }
  const scope = await runtime.resolveTerminalWorkspaceLaunchScope(
    `id:${args.workspaceId}`,
    undefined,
    { readOnly: true }
  )
  const cwd = resolveUserBashWorkspaceCwd(scope)
  const launch = buildUserBashLaunchPlan({
    cwd,
    command: args.command,
    cols: args.cols,
    rows: args.rows
  })
  // Pane admission and daemon spawn can publish identity before the desktop reveal returns.
  const id = USER_BASH_TERMINAL_ID_PREFIX + randomUUID()
  const created = await runtime.createTerminal(`id:${args.workspaceId}`, {
    surfaceOwner: false,
    deferMobileSessionPublish: true,
    sessionId: id,
    isNewSession: true,
    tabId: id,
    preAllocatedHandle: `term_${id}`,
    cwd,
    env: launch.env,
    envToDelete: [...HUMAN_BASH_ENV_KEYS_TO_DELETE],
    oneShotCommand: args.command,
    isolateEnvironment: true,
    ...(args.cols !== undefined && args.rows !== undefined
      ? { initialSize: { cols: args.cols, rows: args.rows } }
      : {})
  })
  if (!created.ptyId) {
    throw new Error('User bash launch did not return a ptyId')
  }
  const base = { ptyId: created.ptyId, handle: created.handle, cwd, shell: launch.shell }
  if (created.exitedBeforeSpawnReply === true) {
    return {
      ...base,
      status: 'completed',
      exitedBeforeSpawnReply: true,
      exitCode: created.exitCode ?? 0,
      ...(created.snapshot !== undefined ? { snapshot: created.snapshot } : {}),
      ...(created.snapshotCols !== undefined ? { snapshotCols: created.snapshotCols } : {}),
      ...(created.snapshotRows !== undefined ? { snapshotRows: created.snapshotRows } : {}),
      ...(created.isAlternateScreen !== undefined
        ? { isAlternateScreen: created.isAlternateScreen }
        : {})
    }
  }
  return { ...base, status: 'running' }
}
