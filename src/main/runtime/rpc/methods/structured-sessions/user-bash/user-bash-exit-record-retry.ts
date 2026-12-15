import type { UserBashJournalRecord } from '../../../../../../shared/native-chat/user-bash/user-bash-journal-item'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'

type PendingUserBashExitCompletion = {
  completedAt: number
  exitCode: number | null
  captured: {
    output: UserBashJournalRecord['output']
    spillPath?: string
    usedAlternateScreen?: boolean
  } | null
}

const pendingUserBashExitCompletions = new Map<string, PendingUserBashExitCompletion>()

function pendingUserBashExitKey(sessionId: string, runId: string): string {
  return `${sessionId}:${runId}`
}

export function deferUserBashExitRecordWrite(
  sessionId: string,
  runId: string,
  completion: PendingUserBashExitCompletion
): void {
  pendingUserBashExitCompletions.set(pendingUserBashExitKey(sessionId, runId), completion)
}

export async function retryDeferredUserBashExitWrites(
  host: StructuredAgentSessionHost,
  sessionId: string,
  readRecord: (runId: string) => Promise<UserBashJournalRecord | undefined>,
  writeRecord: (record: UserBashJournalRecord) => Promise<void>
): Promise<void> {
  for (const [key, pending] of pendingUserBashExitCompletions) {
    if (!key.startsWith(`${sessionId}:`)) {
      continue
    }
    const runId = key.slice(sessionId.length + 1)
    try {
      await host.serialize(sessionId, async () => {
        const current = await readRecord(runId)
        if (current?.state === 'running') {
          await writeRecord({
            ...current,
            state: 'completed',
            completedAt: pending.completedAt,
            exitCode: pending.exitCode,
            ...(pending.captured
              ? {
                  output: pending.captured.output,
                  ...(pending.captured.spillPath ? { spillPath: pending.captured.spillPath } : {})
                }
              : {}),
            ...(pending.captured?.usedAlternateScreen ? { usedAlternateScreen: true } : {})
          })
        }
      })
      pendingUserBashExitCompletions.delete(key)
    } catch {
      /* next start retries again */
    }
  }
}
