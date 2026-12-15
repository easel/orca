import type { RuntimeWorktreeTerminalSleepResult } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { SleepingAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { WorkspaceSleepNotice } from '../../../../shared/workspace/lifecycle/workspace-sleep'
import type { LaunchHostRepo } from '../catalog/worktree-launch-host-repo'
import type { WorkspaceLifecycleQueue } from '../lifecycle/workspace-lifecycle-queue'
import type { WorkspaceSleepPlatform } from './workspace-sleep-platform'
import type { RestoredPane, StartedPty } from '../../terminal/recovery/restored-pane-start'

export type WorkspaceSleepRuntime = {
  readonly workspaceLifecycle: WorkspaceLifecycleQueue | null
  readonly workspaceSleepPlatform: WorkspaceSleepPlatform | null
  listRepos: () => readonly LaunchHostRepo[]
  showManagedWorktree: (
    selector: string
  ) => Promise<{ id: string; repoId: string; hostId?: string | null }>
  listTerminals: (
    selector: string,
    limit: number,
    opts: { requireFreshPtyLiveness?: boolean }
  ) => Promise<unknown>
  sleepTerminalsForWorktree: (
    selector: string,
    options?: { includeOwnedUserBash?: boolean }
  ) => Promise<RuntimeWorktreeTerminalSleepResult>
  ensureStructuredAgentSessionHost: () => Promise<void>
  notifyWorkspaceSleep: (notice: WorkspaceSleepNotice) => void
  wakeRecordsForWorktree: (worktreeId: string) => SleepingAgentSessionRecord[]
  resumeSleptWorkspaceAgents: (worktreeId: string) => Promise<void>
  ensureRestoredPaneStarted: (
    pane: RestoredPane,
    trigger?: { automatic?: boolean }
  ) => Promise<StartedPty | null>
  /** The window's wake of its own completed-agent hibernation, which main does not hold. */
  wakeWindowHibernatedAgents: (worktreeId: string) => void
}
