import { setTimeout as delay } from 'node:timers/promises'
import { USER_BASH_EXIT_WRITE_RETRY_BUDGET_MS } from '../../../../../../shared/native-chat/user-bash/user-bash-limits'
import type { UserBashJournalRecord } from '../../../../../../shared/native-chat/user-bash/user-bash-journal-item'
import { attachUserBashCapture } from '../../../../../native-chat/user-bash/user-bash-capture'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { deferUserBashExitRecordWrite } from './user-bash-exit-record-retry'

export async function completeUserBashRun(
  host: StructuredAgentSessionHost,
  runtime: OrcaRuntimeService,
  sessionId: string,
  runId: string,
  handle: string,
  capture: ReturnType<typeof attachUserBashCapture>,
  readRecord: (runId: string) => Promise<UserBashJournalRecord | undefined>,
  writeRecord: (record: UserBashJournalRecord) => Promise<void>
): Promise<void> {
  let exitCode: number | null = null
  let captured: Awaited<ReturnType<typeof capture.finish>> = null
  try {
    const waited = await runtime.waitForTerminal(handle, { condition: 'exit', timeoutMs: 5_000 })
    exitCode = waited.exitCode
    captured = await capture.finish(exitCode)
  } catch (error) {
    console.warn('[user-bash] failed to capture output on exit', { sessionId, runId, error })
  } finally {
    capture.dispose()
  }

  const completedAt = Date.now()
  let retryMs = 100
  let spentRetryMs = 0
  for (;;) {
    try {
      await host.serialize(sessionId, async () => {
        const current = await readRecord(runId)
        if (current?.state === 'running') {
          await writeRecord({
            ...current,
            state: 'completed',
            completedAt,
            exitCode,
            ...(captured ? { output: captured.output, spillPath: captured.spillPath } : {}),
            ...(captured?.usedAlternateScreen ? { usedAlternateScreen: true } : {})
          })
        }
      })
      return
    } catch (error) {
      if (retryMs === 100) {
        console.warn('[user-bash] retrying the exit record', { sessionId, runId, error })
      }
      if (!host.deps.store.getConversation(sessionId)) {
        return
      }
      spentRetryMs += retryMs
      if (spentRetryMs > USER_BASH_EXIT_WRITE_RETRY_BUDGET_MS) {
        console.warn('[user-bash] exit record retry budget exhausted', { sessionId, runId })
        deferUserBashExitRecordWrite(sessionId, runId, {
          completedAt,
          exitCode,
          captured: captured
            ? {
                output: captured.output,
                ...(captured.spillPath ? { spillPath: captured.spillPath } : {}),
                ...(captured.usedAlternateScreen ? { usedAlternateScreen: true } : {})
              }
            : null
        })
        return
      }
      await delay(retryMs, undefined, { ref: false })
      retryMs = Math.min(retryMs * 2, 30_000)
    }
  }
}

export async function recordRunningUserBash(
  host: StructuredAgentSessionHost,
  runtime: OrcaRuntimeService,
  sessionId: string,
  record: UserBashJournalRecord,
  handle: string,
  writeRecord: (record: UserBashJournalRecord) => Promise<void>,
  readRecord: (runId: string) => Promise<UserBashJournalRecord | undefined>
): Promise<void> {
  const exit = Promise.withResolvers<void>()
  let capture: ReturnType<typeof attachUserBashCapture> | undefined
  let unsubscribe: (() => void) | undefined
  try {
    capture = attachUserBashCapture(runtime, { ptyId: record.ptyId })
    unsubscribe = runtime.subscribeToPtyExit(record.ptyId, exit.resolve)
    await host.serialize(sessionId, () => writeRecord(record))
  } catch (error) {
    unsubscribe?.()
    capture?.dispose()
    const closed = await runtime.closeTerminal(handle).catch(() => null)
    if (!closed?.ptyKilled) {
      try {
        if (!(await runtime.stopUnrecordedUserBashPty(record.ptyId))) {
          throw new Error('PTY exit could not be confirmed')
        }
      } catch (closeError) {
        console.warn('[user-bash] failed to close an unrecorded run', {
          sessionId,
          handle,
          closeError
        })
      }
    }
    throw error
  }

  const finishCapture = capture
  const stopWatching = unsubscribe
  void exit.promise
    .then(() => {
      stopWatching()
      return completeUserBashRun(
        host,
        runtime,
        sessionId,
        record.runId,
        handle,
        finishCapture,
        readRecord,
        writeRecord
      )
    })
    .catch((error: unknown) => {
      finishCapture.dispose()
      console.warn('[user-bash] failed to finalize a run on exit', {
        sessionId,
        runId: record.runId,
        error
      })
    })
}
