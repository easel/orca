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
import { attachUserBashCapture } from '../../../../../native-chat/user-bash/user-bash-capture'
import { launchUserBashPty } from '../../../../../native-chat/user-bash/user-bash-pty-launch'
import { writeUserBashSpill } from '../../../../../native-chat/user-bash/user-bash-spill'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { structuredAgentSessionConversationFence } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-provider-child'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { defineMethod, type RpcContext } from '../../../core'
import { requireStructuredSessionHost as requireSessionHost } from '../creation/structured-agent-session-gate'
import { requireHumanDesktopRpcCaller } from './user-bash-gate'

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

async function completeUserBashRun(
  host: StructuredAgentSessionHost,
  runtime: OrcaRuntimeService,
  sessionId: string,
  runId: string,
  handle: string,
  capture: ReturnType<typeof attachUserBashCapture>
): Promise<void> {
  try {
    const waited = await runtime.waitForTerminal(handle, { condition: 'exit', timeoutMs: 5_000 })
    const captured = await capture.finish(waited.exitCode)
    capture.dispose()
    if (!captured) {
      return
    }
    const journal = (await host.conversation(sessionId)).journal
    const snapshot = await journal.reads.userBashItems()
    const current = snapshot.items.flatMap((item) => {
      const record = item.body.kind === 'status' ? userBashOf(item.body) : null
      return record?.runId === runId ? [record] : []
    })[0]
    if (!current || current.state === 'completed') {
      return
    }
    await appendUserBashRecord(host, sessionId, {
      ...current,
      state: 'completed',
      completedAt: Date.now(),
      exitCode: captured.exitCode,
      output: captured.output,
      spillPath: captured.spillPath,
      ...(captured.usedAlternateScreen ? { usedAlternateScreen: true } : {})
    })
  } catch (error) {
    capture.dispose()
    console.warn('[user-bash] failed to finalize a run on exit', { sessionId, runId, error })
  }
}

function watchUserBashExit(
  host: StructuredAgentSessionHost,
  runtime: OrcaRuntimeService,
  sessionId: string,
  runId: string,
  ptyId: string,
  handle: string,
  capture: ReturnType<typeof attachUserBashCapture>
): void {
  const unsubscribe = runtime.subscribeToPtyExit(ptyId, () => {
    unsubscribe()
    void host.serialize(sessionId, () =>
      completeUserBashRun(host, runtime, sessionId, runId, handle, capture)
    )
  })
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
  const capture = attachUserBashCapture(ctx.runtime, { ptyId: launched.ptyId })
  let record: UserBashJournalRecord = {
    runId,
    ptyId: launched.ptyId,
    command: params.command,
    cwd: launched.cwd,
    state: 'running',
    exitCode: null,
    startedAt
  }
  if (launched.status === 'completed') {
    const snapshot = launched.snapshot ?? ''
    const finalized = await snapshotCapture(snapshot)
    capture.dispose()
    record = {
      ...record,
      state: 'completed',
      exitCode: launched.exitCode,
      completedAt: startedAt,
      output: finalized.output,
      spillPath: finalized.spillPath,
      ...(launched.isAlternateScreen ? { usedAlternateScreen: true } : {})
    }
  } else {
    watchUserBashExit(
      host,
      ctx.runtime,
      params.sessionId,
      runId,
      launched.ptyId,
      launched.handle,
      capture
    )
  }
  await host.serialize(params.sessionId, () => appendUserBashRecord(host, params.sessionId, record))
  return { runId, ptyId: launched.ptyId, handle: launched.handle, cwd: launched.cwd }
}

async function handleExcludeUserBash(
  params: { sessionId: string; runId: string; excluded: boolean },
  ctx: RpcContext
): Promise<{ runId: string; excluded: boolean }> {
  requireHumanDesktopRpcCaller(ctx)
  const host = requireSessionHost(ctx, params.sessionId)
  requireLocalSessionWorkspace(host, params.sessionId)
  const journal = (await host.conversation(params.sessionId)).journal
  const snapshot = await journal.reads.userBashItems()
  const record = snapshot.items.flatMap((item) => {
    const row = item.body.kind === 'status' ? userBashOf(item.body) : null
    return row?.runId === params.runId ? [row] : []
  })[0]
  if (!record) {
    throw agentSessionRefusalError(
      'agent_session_operation_invalid',
      { reason: 'requestMalformed' },
      'agent_session_operation_invalid'
    )
  }
  const excluded = params.excluded
  if (record.excluded === excluded) {
    return { runId: params.runId, excluded }
  }
  await host.serialize(params.sessionId, () =>
    appendUserBashRecord(host, params.sessionId, {
      ...record,
      excluded: excluded || undefined
    })
  )
  return { runId: params.runId, excluded }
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
