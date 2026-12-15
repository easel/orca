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

/** Unread non-excluded runs, those a refused send claimed, and those this send claimed (a retry re-carries them). */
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
    return record &&
      !record.excluded &&
      (record.readWith === undefined ||
        record.readWith === submission.clientMessageId ||
        refused(record.readWith))
      ? [record]
      : []
  })
}

/** Revise each run as read with this send before the provider sees it: at most once to the agent. */
export async function markUserBashItemsRead(
  journal: UserBashRideAlongJournal,
  records: readonly UserBashJournalRecord[],
  clientMessageId: string,
  fence: number
): Promise<void> {
  for (const record of records) {
    if (record.readWith === clientMessageId) {
      continue
    }
    const read = { ...record, readWith: clientMessageId }
    await journal.appendItem(
      { provider: 'orca', clientMessageId: userBashClientMessageId(record.runId) },
      userBashBody(read),
      { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  }
}

/** What the agent is told of `records`; nothing when there are none. */
export function userBashRideAlong(records: readonly UserBashJournalRecord[]): string[] {
  return records.length === 0 ? [] : [userBashPreamble(records)]
}
