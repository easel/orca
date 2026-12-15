// User bash runs the person saw as transcript rows ride ahead of their next words, once, inside the
// serialized handover so two devices sending at once cannot both carry the same run.

import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem,
  type AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import { refusedBeforeWrite } from '../../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import {
  userBashBody,
  userBashClientMessageId,
  userBashOf,
  userBashPreamble,
  type UserBashJournalRecord
} from '../../../shared/native-chat/user-bash/user-bash-journal-item'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import { sendCarriesRideAlong } from './structured-agent-session-automation-results'

type UserBashRideAlongJournal = Pick<AgentSessionJournal, 'appendItem'> & {
  reads: Pick<AgentSessionJournal['reads'], 'userBashItems'>
}

/** Completed, non-excluded runs without a carrier that may have reached the provider. */
export async function carriedUserBashItems(
  journal: UserBashRideAlongJournal,
  turnScope: AgentJournalTurnScope,
  submission: AgentJournalSubmission,
  body: AgentJournalMessageItem
): Promise<UserBashJournalRecord[]> {
  if (!sendCarriesRideAlong(turnScope, submission, body)) {
    return []
  }
  const { items, submissions } = await journal.reads.userBashItems()
  const refused = (carrierId: string) => {
    const carrier = submissions.find((send) => send.clientMessageId === carrierId)
    return carrier !== undefined && refusedBeforeWrite(carrier)
  }
  return items.flatMap(({ body: item }) => {
    const record = item.kind === 'status' ? userBashOf(item) : null
    return record?.state === 'completed' &&
      !record.excluded &&
      (record.readWith === undefined || refused(record.readWith))
      ? [record]
      : []
  })
}

/** Persist the carrier before dispatch; at-least-once delivery may still re-send after a lost provider ack. */
export async function markUserBashItemsRead(
  journal: UserBashRideAlongJournal,
  records: readonly UserBashJournalRecord[],
  clientMessageId: string,
  fence: number
): Promise<void> {
  const { items } = await journal.reads.userBashItems()
  const currentByRunId = new Map<string, UserBashJournalRecord>()
  for (const { body: item } of items) {
    const current = item.kind === 'status' ? userBashOf(item) : null
    if (current) {
      currentByRunId.set(current.runId, current)
    }
  }
  for (const record of records) {
    const current = currentByRunId.get(record.runId) ?? record
    if (current.readWith === clientMessageId) {
      continue
    }
    const read = { ...current, readWith: clientMessageId }
    await journal.appendItem(
      { provider: 'orca', clientMessageId: userBashClientMessageId(record.runId) },
      userBashBody(read),
      { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    currentByRunId.set(record.runId, read)
  }
}

/** What the agent is told of `records`; nothing when there are none. */
export function userBashRideAlong(records: readonly UserBashJournalRecord[]): string[] {
  return records.length === 0 ? [] : [userBashPreamble(records)]
}
