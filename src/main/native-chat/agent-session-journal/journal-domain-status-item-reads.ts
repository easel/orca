import type {
  AgentJournalRenderItem,
  AgentJournalSnapshot
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { automationResultNoteOf } from '../../../shared/bots/bot-automation-result-note'
import { userBashOf } from '../../../shared/native-chat/user-bash/user-bash-journal-item'
import { journalDomainSubmission } from './journal-domain-status-inputs'
import { journalDomainContextHead } from './journal-sql-continuation-context'
import type { JournalSqlScope } from './journal-sql-scope'

/** Status rows since the clear that are automation-result notes, and each reading send. */
export function readAutomationResultNotes(
  scope: JournalSqlScope,
  floor: number
): AgentJournalSnapshot {
  const items = statusRowsSince(scope, floor, automationResultNoteOf)
  const readers = new Set(
    items.flatMap((item) => {
      const note = item.body.kind === 'status' ? automationResultNoteOf(item.body) : null
      return note?.readWith ? [note.readWith] : []
    })
  )
  return statusSnapshot(scope, items, readers)
}

/** Status rows since the clear that are user-bash runs, and each reading send. */
export function readUserBashItems(scope: JournalSqlScope, floor: number): AgentJournalSnapshot {
  const items = statusRowsSince(scope, floor, userBashOf)
  const readers = new Set(
    items.flatMap((item) => {
      const record = item.body.kind === 'status' ? userBashOf(item.body) : null
      return record?.readWith ? [record.readWith] : []
    })
  )
  return statusSnapshot(scope, items, readers)
}

function statusRowsSince<T>(
  scope: JournalSqlScope,
  floor: number,
  match: (body: AgentJournalRenderItem['body']) => T | null
): AgentJournalRenderItem[] {
  return scope.db
    .prepare(`SELECT payload_json FROM journal_items WHERE session_id=? AND epoch=? AND hidden=0
    AND kind='status' AND sequence>? ORDER BY sequence,sequence_index,ordinal`)
    .all(...scope.prefix, floor)
    .map((row) => scope.decode<AgentJournalRenderItem>(scope.examined(row).payload_json))
    .filter((item) => item.body.kind === 'status' && match(item.body) !== null)
}

function statusSnapshot(
  scope: JournalSqlScope,
  items: AgentJournalRenderItem[],
  readers: ReadonlySet<string>
): AgentJournalSnapshot {
  return {
    sessionId: scope.sessionId,
    cursor: journalDomainContextHead(scope.db, scope),
    items,
    submissions: [...readers].flatMap((id) => journalDomainSubmission(scope, id) ?? [])
  }
}
