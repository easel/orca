import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV } from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { TerminalCreateOptions } from './terminal-create-options'
import type { SpawnIntent } from '../../../../shared/terminal/pty/admission/spawn-admission-contract'
import type { PaneSpawnOperation } from '../../../ipc/pty/pane/pane-spawn-operation'
import type { TerminalOscColorQueryReplyColors } from '../../../../shared/terminal/protocol/queries/terminal-osc-color-reply'
import type { PairedLauncherSpawnArgs } from '../view/terminal-view-attribute-store'
import { newTabIn } from '../layout/runtime-terminal-spawn-placement'

// No renderer exists yet; main must answer startup queries or agents such as Muse silently exit.
const BACKGROUND_TERMINAL_SPAWN_FLAGS = {
  initiallyHidden: true,
  persistHostSessionBinding: true
} as const

const spawnShellInputs = ({
  shellOverride,
  launchRuntime
}: Pick<TerminalCreateOptions, 'shellOverride' | 'launchRuntime'>) => ({
  ...(shellOverride ? { shellOverride } : {}),
  ...(launchRuntime ? { launchRuntime } : {})
})

/** Abort disconnected callers, refuse sleeping workspaces, and pass fork intent and the user's act for host validation. */
function callerSpawnScope(
  opts: Pick<TerminalCreateOptions, 'signal' | 'refuseSleptWorktree' | 'spawnIntent' | 'wslUserAct'>
): {
  signal?: AbortSignal
  refuseSleptWorktree?: true
  spawnIntent?: SpawnIntent
  wslUserAct?: true
} {
  return {
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(opts.refuseSleptWorktree ? { refuseSleptWorktree: true } : {}),
    ...(opts.spawnIntent ? { spawnIntent: opts.spawnIntent } : {}),
    ...(opts.wslUserAct ? { wslUserAct: true } : {})
  }
}

export function resolveFreshSpawnEnv(args: {
  isolateEnvironment: boolean
  baseEnv: Record<string, string>
  sequencedStartupCommand: string | undefined
  agentTeamsEnv: Record<string, string> | undefined
  buildWorkspaceEnv: (
    baseEnv: Record<string, string>,
    agentTeamsEnv?: Record<string, string>
  ) => Record<string, string>
}): Record<string, string> {
  if (args.isolateEnvironment) {
    return args.baseEnv
  }
  const env = args.sequencedStartupCommand
    ? { ...args.baseEnv, [SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]: args.sequencedStartupCommand }
    : args.baseEnv
  return args.buildWorkspaceEnv(env, args.agentTeamsEnv)
}

export function oneShotEarlyExitFields(
  launchOpts: Pick<TerminalCreateOptions, 'oneShotCommand'>,
  result: {
    exitedBeforeSpawnReply?: true
    exitCode?: number
    snapshot?: string
    snapshotCols?: number
    snapshotRows?: number
    isAlternateScreen?: boolean
  }
): {
  exitedBeforeSpawnReply?: true
  exitCode?: number
  snapshot?: string
  snapshotCols?: number
  snapshotRows?: number
  isAlternateScreen?: boolean
} {
  if (launchOpts.oneShotCommand === undefined || result.exitedBeforeSpawnReply !== true) {
    return {}
  }
  return {
    exitedBeforeSpawnReply: true as const,
    ...(result.exitCode !== undefined ? { exitCode: result.exitCode } : {}),
    ...(result.snapshot !== undefined ? { snapshot: result.snapshot } : {}),
    ...(result.snapshotCols !== undefined ? { snapshotCols: result.snapshotCols } : {}),
    ...(result.snapshotRows !== undefined ? { snapshotRows: result.snapshotRows } : {}),
    ...(result.isAlternateScreen !== undefined
      ? { isAlternateScreen: result.isAlternateScreen }
      : {})
  }
}

export function assertTerminalCreateSelector(
  selector: string | undefined,
  opts: Pick<TerminalCreateOptions, 'startupAgent' | 'oneShotCommand' | 'isolateEnvironment'>
): void {
  if (opts.startupAgent && selector === undefined) {
    throw new Error(`startupAgent ${opts.startupAgent} requires a workspace selector.`)
  }
  if ((opts.oneShotCommand !== undefined || opts.isolateEnvironment) && selector === undefined) {
    throw new Error('oneShotCommand and isolateEnvironment require a workspace selector.')
  }
}

export function terminalSpawnOptions({
  launchOpts,
  workspace,
  preAllocatedHandle,
  tabId,
  leafId,
  terminalColorQueryReplies,
  launcherSpawnArgs,
  commit,
  operation
}: {
  launchOpts: TerminalCreateOptions
  workspace: TerminalWorkspaceLaunchScope
  preAllocatedHandle: string
  tabId: string
  leafId: string
  terminalColorQueryReplies: TerminalOscColorQueryReplyColors | null
  launcherSpawnArgs: PairedLauncherSpawnArgs
  commit: () => void
  operation: PaneSpawnOperation
}) {
  return {
    ...(launchOpts.oneShotCommand !== undefined
      ? { oneShotCommand: launchOpts.oneShotCommand }
      : {}),
    ...(launchOpts.isolateEnvironment === true ? { isolateEnvironment: true } : {}),
    launchAgent: launchOpts.launchAgent,
    ...(launchOpts.trustWorktreeId ? { trustWorktreeId: launchOpts.trustWorktreeId } : {}),
    ...(launchOpts.appliedSessionOptions
      ? { appliedSessionOptions: launchOpts.appliedSessionOptions }
      : {}),
    commandDelivery: 'provider' as const,
    startupCommandDelivery: launchOpts.startupCommandDelivery,
    resumeProviderSession: launchOpts.resumeProviderSession,
    ...(launchOpts.resumeOrigin ? { resumeOrigin: launchOpts.resumeOrigin } : {}),
    telemetry: launchOpts.telemetry,
    connectionId: workspace.connectionId,
    resolvedWorkspace: workspace,
    preAllocatedHandle,
    tabId,
    leafId,
    ...spawnShellInputs(launchOpts),
    ...(terminalColorQueryReplies ? { terminalColorQueryReplies } : {}),
    ...launcherSpawnArgs,
    terminalKittyKeyboardProtocol: launchOpts.terminalKittyKeyboardProtocol,
    ...(launchOpts.agentSessionClaim
      ? {
          agentSessionEnsure: {
            claim: launchOpts.agentSessionClaim,
            surface: {
              worktreeId: workspace.id,
              tabId,
              leafId,
              terminalHandle: preAllocatedHandle
            }
          }
        }
      : {}),
    ...(launchOpts.agentSessionCreateOperationId
      ? {
          agentSessionCreateOperationId: launchOpts.agentSessionCreateOperationId
        }
      : {}),
    ...callerSpawnScope(launchOpts),
    ...(launchOpts.onPtySpawnCommitted ? { onPtySpawnCommitted: commit } : {}),
    ...(launchOpts.onBeforeProviderSpawn
      ? { onBeforeProviderSpawn: launchOpts.onBeforeProviderSpawn }
      : {}),
    paneSpawnOperation: operation,
    ...newTabIn(launchOpts),
    ...(launchOpts.afterTabId ? { afterTabId: launchOpts.afterTabId } : {}),
    ...(launchOpts.sessionId ? { sessionId: launchOpts.sessionId } : {}),
    ...(launchOpts.isNewSession ? { isNewSession: true } : {}),
    ...(launchOpts.historySeed ? { historySeed: launchOpts.historySeed } : {}),
    ...BACKGROUND_TERMINAL_SPAWN_FLAGS
  }
}
