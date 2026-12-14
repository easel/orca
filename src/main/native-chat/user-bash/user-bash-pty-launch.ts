import { restoreManagedDataAccountEnvironment } from '../../../shared/agent-launch/environment/managed-data-account-environment'
import { restoreOrStripOverlayEnv } from '../../../shared/agent-launch/startup/agent-overlay-env'
import {
  BOT_TOOLS_TOKEN_ENV,
  MCP_TOKEN_ENV,
  ORCA_AGENT_SESSION_ID_ENV,
  ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV,
  ORCA_AGENT_SESSION_TOOL_TOKEN_ENV
} from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  PARENT_AGENT_SESSION_STAMP_ENV_KEYS,
  stripInheritedAgentSessionEnv
} from '../../../shared/agent-launch/startup/parent-agent-session-env'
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
import type { TerminalCreateOptions } from '../../runtime/terminal/launch/terminal-create-options'

const STRIPPED_INTERNAL_ENV_PREFIXES = [
  'ORCA_AGENT_',
  'ORCA_BOT_',
  'ORCA_MCP_',
  'ORCA_CLAUDE_',
  'ORCA_CODEX_',
  'ORCA_OPENCODE_',
  'ORCA_PI_',
  'ORCA_DATA_ACCOUNT_',
  'ORCA_HERMES_',
  'ORCA_ACP_',
  'ORCA_SHARED_TOOL_'
] as const

export const HUMAN_BASH_ENV_KEYS_TO_DELETE: readonly string[] = [
  ORCA_AGENT_SESSION_ID_ENV,
  ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV,
  ORCA_AGENT_SESSION_TOOL_TOKEN_ENV,
  'ORCA_AGENT_LAUNCH_TOKEN',
  ORCA_SCRUB_SAFE_LAUNCH_ENV,
  ORCA_SCRUB_SAFE_PANE_ENV,
  BOT_TOOLS_TOKEN_ENV,
  MCP_TOKEN_ENV,
  'ORCA_AGENT_HOOK_PORT',
  'ORCA_AGENT_HOOK_TOKEN',
  'ORCA_AGENT_HOOK_ENV',
  'ORCA_AGENT_HOOK_VERSION',
  'ORCA_AGENT_HOOK_TRANSPORT',
  'ORCA_AGENT_HOOK_ENDPOINT',
  'ORCA_AGENT_HOOK_NODE',
  'ORCA_AGENT_HOOK_OPENCODE_TUI',
  'ORCA_AGENT_HOOKS_DISABLED',
  'ORCA_AGENT_TEAMS_TEAM_ID',
  'ORCA_AGENT_TEAMS_SHIM_BIN',
  'ORCA_AGENT_TEAMS_SHIM_DIR',
  ORCA_STRUCTURED_SESSION_ENV,
  'ORCA_TERMINAL_HANDLE',
  'ORCA_PANE_KEY',
  'ORCA_TAB_ID',
  'ORCA_WORKTREE_ID',
  'ORCA_WORKSPACE_ID',
  'ORCA_PROJECT_GROUP_ID',
  'ORCA_WORKSPACE_ROOT',
  'CODEX_HOME',
  'ORCA_CODEX_HOME',
  'ORCA_CODEX_LAUNCH_PREFLIGHT',
  'CLAUDE_CONFIG_DIR',
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  'ORCA_OPENCODE_CONFIG_DIR',
  'ORCA_OPENCODE_SOURCE_CONFIG_DIR',
  'PI_NO_PTY',
  'ORCA_PI_SOURCE_AGENT_DIR',
  'ORCA_PI_PREFILL',
  'ORCA_SHELL_FEATURES',
  'ORCA_HISTFILE',
  'ELECTRON_RUN_AS_NODE',
  'BUN_BE_BUN',
  ...PARENT_AGENT_SESSION_STAMP_ENV_KEYS,
  ...ORCAD_SERVER_LAUNCH_ENV_KEYS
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
  ) => Promise<Pick<RuntimeTerminalCreate, 'ptyId' | 'handle'>>
}

export type UserBashLaunchPlan = {
  shell: string
  shellArgs: string[]
  cwd: string
  validationCwd: string
  env: Record<string, string>
  plan: PtyShellLaunchPlan
}

export type LaunchUserBashPtyResult = {
  ptyId: string
  handle: string
  cwd: string
  shell: string
}

/** Builds a clean human-shell environment stripped of agent tokens, hook endpoints, and overlays. */
export function buildHumanBashEnvironment(
  baseEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value !== undefined) {
      env[key] = value
    }
  }
  stripInheritedAgentSessionEnv(env, { platform })
  restoreManagedDataAccountEnvironment(env)
  restoreOrStripOverlayEnv(
    env,
    {
      primary: 'OPENCODE_CONFIG_DIR',
      overlay: 'ORCA_OPENCODE_CONFIG_DIR',
      source: 'ORCA_OPENCODE_SOURCE_CONFIG_DIR'
    },
    baseEnv
  )
  restoreOrStripOverlayEnv(
    env,
    {
      primary: 'PI_CODING_AGENT_DIR',
      overlay: 'PI_CODING_AGENT_DIR',
      source: 'ORCA_PI_SOURCE_AGENT_DIR'
    },
    baseEnv
  )
  const keysToDelete = new Set(
    platform === 'win32'
      ? HUMAN_BASH_ENV_KEYS_TO_DELETE.map((key) => key.toUpperCase())
      : HUMAN_BASH_ENV_KEYS_TO_DELETE
  )
  for (const key of Object.keys(env)) {
    const normalized = platform === 'win32' ? key.toUpperCase() : key
    if (
      keysToDelete.has(normalized) ||
      STRIPPED_INTERNAL_ENV_PREFIXES.some((prefix) => normalized.startsWith(prefix))
    ) {
      delete env[key]
    }
  }
  env.TERM ??= 'xterm-256color'
  env.COLORTERM ??= 'truecolor'
  env.LANG ??= 'en_US.UTF-8'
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
  const created = await runtime.createTerminal(`id:${args.workspaceId}`, {
    surfaceOwner: false,
    cwd,
    env: launch.env,
    envToDelete: [...HUMAN_BASH_ENV_KEYS_TO_DELETE],
    oneShotCommand: args.command,
    ...(args.cols !== undefined && args.rows !== undefined
      ? { initialSize: { cols: args.cols, rows: args.rows } }
      : {})
  })
  if (!created.ptyId) {
    throw new Error('User bash launch did not return a ptyId')
  }
  return {
    ptyId: created.ptyId,
    handle: created.handle,
    cwd,
    shell: launch.shell
  }
}
