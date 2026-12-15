import { randomUUID } from 'node:crypto'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionRefusalError } from '../../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { isNativeLocalLocation } from '../../../../../../shared/execution-host/execution-host'
import { capUserBashOutput } from '../../../../../../shared/native-chat/user-bash/user-bash-limits'
import {
  userBashBody,
  userBashClientMessageId,
  userBashOf,
  type UserBashJournalRecord
} from '../../../../../../shared/native-chat/user-bash/user-bash-journal-item'
import {
  ExcludeUserBashParams,
  StartUserBashParams
} from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-user-bash-params'
import { launchUserBashPty } from '../../../../../native-chat/user-bash/user-bash-pty-launch'
import { writeUserBashSpill } from '../../../../../native-chat/user-bash/user-bash-spill'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { structuredAgentSessionConversationFence } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-provider-child'
import { defineMethod, type RpcContext } from '../../../core'
import { requireStructuredSessionHost as requireSessionHost } from '../creation/structured-agent-session-gate'
import { requireHumanDesktopRpcCaller } from './user-bash-gate'
import { retryDeferredUserBashExitWrites } from './user-bash-exit-record-retry'
import { recordRunningUserBash } from './user-bash-run-recording'

const USER_BASH_HOST_UNAVAILABLE_RE =
  /one_shot_isolation_|User bash launch is only supported|Workspace has no working directory/

async function appendUserBashRecord(
  host: StructuredAgentSessionHost,
  sessionId: string,
  record: UserBashJournalRecord
): Promise<void> {
  const { journal } = await host.conversation(sessionId)
  await journal.appendItem(
    { provider: 'orca', clientMessageId: userBashClientMessageId(record.runId) },
    userBashBody(record),
    {
      fence: structuredAgentSessionConversationFence(host.deps.store, sessionId),
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    }
  )
}

async function snapshotCapture(snapshot: string) {
  const output = capUserBashOutput(snapshot)
  return {
    output,
    spillPath: await writeUserBashSpill(snapshot),
    usedAlternateScreen: false
  }
}

function refuseUserBashOnHost(message: string): never {
  throw agentSessionRefusalError(
    'agent_session_operation_invalid',
    { reason: 'requestMalformed' },
    message
  )
}

function refuseUserBashExclude(message: string): never {
  throw new Error(message)
}

function requireLocalSessionWorkspace(
  host: StructuredAgentSessionHost,
  sessionId: string
): { workspaceId: string } {
  const location = host.attentionReads.sessionLocation(sessionId)
  if (!location || !isNativeLocalLocation(location)) {
    throw agentSessionRefusalError(
      'structured_agent_session_unsupported',
      { reason: 'clientCapabilityMissing' },
      'structured_agent_session_unsupported'
    )
  }
  return { workspaceId: location.workspaceId }
}

function isUserBashLaunchRefusal(error: unknown): boolean {
  return error instanceof Error && USER_BASH_HOST_UNAVAILABLE_RE.test(error.message)
}

async function readUserBashRecord(
  host: StructuredAgentSessionHost,
  sessionId: string,
  runId: string
): Promise<UserBashJournalRecord | undefined> {
  const { journal } = await host.conversation(sessionId)
  const { items } = await journal.reads.userBashItems()
  for (const { body } of items) {
    const record = userBashOf(body)
    if (record?.runId === runId) {
      return record
    }
  }
  return undefined
}

async function handleStartUserBash(
  params: {
    sessionId: string
    command: string
    cols?: number
    rows?: number
  },
  ctx: RpcContext
): Promise<{ runId: string; ptyId: string; handle: string; cwd: string }> {
  requireHumanDesktopRpcCaller(ctx)
  const host = requireSessionHost(ctx, params.sessionId)
  await retryDeferredUserBashExitWrites(
    host,
    params.sessionId,
    (runId) => readUserBashRecord(host, params.sessionId, runId),
    (record) => appendUserBashRecord(host, params.sessionId, record)
  )
  const { workspaceId } = requireLocalSessionWorkspace(host, params.sessionId)
  const runId = randomUUID()
  const startedAt = Date.now()
  let launched: Awaited<ReturnType<typeof launchUserBashPty>>
  try {
    launched = await launchUserBashPty(ctx.runtime, {
      workspaceId,
      command: params.command,
      cols: params.cols,
      rows: params.rows
    })
  } catch (error) {
    if (isUserBashLaunchRefusal(error)) {
      refuseUserBashOnHost(error instanceof Error ? error.message : 'user_bash_unavailable')
    }
    throw error
  }
  const record: UserBashJournalRecord = {
    runId,
    ptyId: launched.ptyId,
    command: params.command,
    cwd: launched.cwd,
    state: 'running',
    exitCode: null,
    startedAt
  }
  if (launched.status === 'completed') {
    const finalized = await snapshotCapture(launched.snapshot ?? '')
    await host.serialize(params.sessionId, () =>
      appendUserBashRecord(host, params.sessionId, {
        ...record,
        state: 'completed',
        exitCode: launched.exitCode,
        completedAt: Date.now(),
        output: finalized.output,
        spillPath: finalized.spillPath,
        ...(launched.isAlternateScreen ? { usedAlternateScreen: true } : {})
      })
    )
  } else {
    await recordRunningUserBash(
      host,
      ctx.runtime,
      params.sessionId,
      record,
      launched.handle,
      (body) => appendUserBashRecord(host, params.sessionId, body),
      (runId) => readUserBashRecord(host, params.sessionId, runId)
    )
  }
  return { runId, ptyId: launched.ptyId, handle: launched.handle, cwd: launched.cwd }
}

async function handleExcludeUserBash(
  params: { sessionId: string; runId: string; excluded: boolean },
  ctx: RpcContext
): Promise<{ runId: string; excluded: boolean }> {
  requireHumanDesktopRpcCaller(ctx)
  const host = requireSessionHost(ctx, params.sessionId)
  requireLocalSessionWorkspace(host, params.sessionId)
  const { sessionId, runId, excluded } = params
  await host.serialize(sessionId, async () => {
    const record = await readUserBashRecord(host, sessionId, runId)
    if (!record) {
      throw agentSessionRefusalError(
        'agent_session_operation_invalid',
        { reason: 'requestMalformed' },
        'agent_session_operation_invalid'
      )
    }
    if (excluded) {
      if (record.state === 'running') {
        refuseUserBashExclude('Cannot exclude a Bash Mode run that is still running.')
      }
      if (record.readWith !== undefined) {
        refuseUserBashExclude('Cannot exclude a Bash Mode run the agent already read.')
      }
    }
    if ((record.excluded === true) !== excluded) {
      await appendUserBashRecord(host, sessionId, {
        ...record,
        excluded: excluded || undefined
      })
    }
  })
  return { runId, excluded }
}

export const STRUCTURED_AGENT_SESSION_USER_BASH_METHODS = [
  defineMethod({
    name: 'agentSession.startUserBash',
    permission: 'workspace',
    share: 'not-shared',
    params: StartUserBashParams,
    handler: handleStartUserBash
  }),
  defineMethod({
    name: 'agentSession.excludeUserBash',
    permission: 'workspace',
    share: 'not-shared',
    params: ExcludeUserBashParams,
    handler: handleExcludeUserBash
  })
]
