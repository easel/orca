import { randomUUID } from 'node:crypto'
import { USER_BASH_TERMINAL_ID_PREFIX } from '../../../shared/native-chat/user-bash/user-bash-terminal-id'
import type { RuntimeTerminalCreate } from '../../../shared/terminal/runtime/runtime-terminal-create-contract'
import {
  createPtyShellLaunchPlan,
  type PtyShellLaunchPlan
} from '../../daemon/pty-subprocess/shell-launch-plan'
import type { PtySubprocessOptions } from '../../daemon/pty-subprocess/pty-subprocess'
import type { TerminalCreateOptions } from '../../runtime/terminal/launch/terminal-create-options'
import { buildHumanBashEnvironment, HUMAN_BASH_ENV_KEYS_TO_DELETE } from './user-bash-human-env'
import {
  resolveUserBashWorkspaceCwd,
  type UserBashWorkspaceScope
} from './user-bash-workspace-scope'

export {
  buildHumanBashEnvironment,
  HUMAN_BASH_ENV_KEYS_TO_DELETE,
  isAllowedHumanBashEnvKey
} from './user-bash-human-env'
export type { UserBashWorkspaceScope } from './user-bash-workspace-scope'
export { resolveUserBashWorkspaceCwd } from './user-bash-workspace-scope'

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
  stopUnrecordedUserBashPty?: (ptyId: string) => Promise<boolean>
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
  const stopCapture = async (ptyId: string): Promise<void> => {
    if ((await runtime.stopUnrecordedUserBashPty?.(ptyId).catch(() => false)) !== true) {
      throw new Error('User bash launch could not stop the capture pty')
    }
  }
  const created = await runtime
    .createTerminal(`id:${args.workspaceId}`, {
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
    .catch(async (error: unknown) => {
      await stopCapture(id).catch(() => false)
      throw error
    })
  if (!created.ptyId) {
    await stopCapture(id).catch(() => false)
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
