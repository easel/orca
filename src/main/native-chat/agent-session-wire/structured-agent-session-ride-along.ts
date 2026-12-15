// What rides ahead of a person's words, once: the host's turn context, then unread automation results.
// Ahead of all that, what this message alone needs said, on every send of a person's message.

import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem,
  type AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentSessionSendCarriesStoppedHistory,
  agentSessionSendDeliversStoppedHistory,
  isPromptCommand
} from '../../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import type { AgentJournalTurnScope } from '../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import type { AgentSessionHandoverContext } from './host/structured-agent-session-host-types'
import { agentSessionInstructionsContext } from '../../runtime/agent-session/records/agent-session-instructions-receipt'
import type { BoundedMap } from '../../../shared/collections/bounded-map'
import type { AutomationResultNote } from '../../../shared/bots/bot-automation-result-note'
import {
  automationResultsRideAlong,
  carriedAutomationResults,
  markAutomationResultsRead,
  sendCarriesRideAlong,
  withRideAlong
} from './structured-agent-session-automation-results'
import {
  carriedUserBashItems,
  markUserBashItemsRead,
  userBashRideAlong
} from './structured-agent-session-user-bash-ride-along'
import type { UserBashJournalRecord } from '../../../shared/native-chat/user-bash/user-bash-journal-item'
import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import { StructuredAgentSessionInputNotAdmitted } from './delivery/structured-agent-session-input-admission'
import {
  markReplacementCaughtUp,
  readReplacementCatchUp,
  owedHistoryCatchUp
} from './structured-agent-session-replacement-catch-up'

export type StructuredAgentSessionRideAlong = {
  /** Claims what rides, after the pending write. A fresh agent started for this send reads the host's
   *  context again, so it never gets what its start already gave it. */
  claim: (fence: number, turnScope: AgentJournalTurnScope) => Promise<void>
  reserveUserBash: (
    fence: number,
    turnScope: AgentJournalTurnScope,
    serialize: (write: () => Promise<void>) => Promise<void>,
    isCurrent: () => boolean
  ) => Promise<void>
  /** Reads and writes any owed replacement history outside the chat's serialized queue. */
  prepareCatchUp: (signal?: AbortSignal) => Promise<void>
  /** `sent` with what rides along, behind any provider `handoff` context. */
  outgoing: (sent: AgentJournalMessageItem, handoff?: string | null) => AgentJournalMessageItem
  /** The agent took the turn: the host's context is given, and its row is written. */
  taken: (fence: number) => Promise<void>
}

// Synchronous to the pending write: a yield before it lets the loop hand over a settled send again.
export function structuredAgentSessionRideAlong(
  ctx: Pick<AgentSessionHandoverContext, 'sessionId' | 'journal' | 'turnContext'> &
    Partial<Pick<AgentSessionHandoverContext, 'record' | 'recordRanOptions'>> & {
      catchUpFailures?: BoundedMap<string, number>
    },
  submission: AgentJournalSubmission,
  body: AgentJournalMessageItem
): StructuredAgentSessionRideAlong {
  // Every message that starts a turn names it, attachments or not; the plan rides only on some.
  const readPlan = (scope: AgentJournalTurnScope) => {
    if (scope.kind === 'thread') {
      ctx.turnContext?.handedOver?.(ctx.sessionId, body)
    }
    if (!ctx.turnContext || scope.kind !== 'thread') {
      return Promise.resolve(null)
    }
    carried = sendCarriesRideAlong(scope, submission, body)
    if (carried) {
      return ctx.turnContext.plan(ctx.sessionId, body, held, submission.clientMessageId)
    }
    // A command must open the prompt; the update waits for the next turn it can go ahead of.
    return isPromptCommand(body)
      ? Promise.resolve(null)
      : (ctx.turnContext.launchUpdate?.(ctx.sessionId, body, held) ?? Promise.resolve(null))
  }
  // Whether the whole ride-along goes with this send; otherwise only the host's context update
  // (`launchUpdate`), kept apart from the message's own blocks.
  let carried = false
  let plan: Awaited<ReturnType<typeof readPlan>> = null
  let results: AutomationResultNote[] = []
  let userBash: UserBashJournalRecord[] = []
  let userBashReserved = false
  let mentions: string | null = null
  /** The provider context the plan was read against; its receipt lands only in that one. */
  let context: string | null = null
  let held: string | null | undefined
  let replacementTarget:
    | { linkId: string; beforeFence: number; wslDistro: string | null; announce?: string }
    | undefined
  let replacementPreparedLinkId: string | undefined
  let catchUp: Awaited<ReturnType<typeof readReplacementCatchUp>> = null
  return {
    claim: async (fence, scope) => {
      const record = ctx.record?.()
      const link = owedHistoryCatchUp(record)
      if (
        record &&
        link &&
        scope.kind === 'thread' &&
        sendDeliversReplacementCatchUp(submission, body)
      ) {
        replacementTarget = {
          linkId: link.linkId,
          beforeFence: link.beforeFence ?? fence + 1,
          announce: link.announce,
          wslDistro: record.location.wslDistro
        }
      } else {
        replacementTarget = undefined
        replacementPreparedLinkId = undefined
        catchUp = null
      }
      context = record ? agentSessionInstructionsContext(record) : null
      held = record ? (record.instructionsKey ?? null) : undefined
      const [read, named] = await Promise.all([
        readPlan(scope),
        agentSessionSendDeliversStoppedHistory(submission, body)
          ? ctx.turnContext?.mentions?.(ctx.sessionId, body).catch(() => null)
          : null
      ])
      plan = read
      mentions = named ?? null
      results = await carriedAutomationResults(ctx.journal, scope, submission, body)
      await markAutomationResultsRead(ctx.journal, results, submission.clientMessageId, fence)
    },
    reserveUserBash: async (fence, scope, serialize, isCurrent) => {
      if (userBashReserved || !sendCarriesRideAlong(scope, submission, body)) {
        return
      }
      try {
        await serialize(async () => {
          if (!isCurrent()) {
            return
          }
          userBash = await carriedUserBashItems(ctx.journal, scope, submission, body)
          await markUserBashItemsRead(ctx.journal, userBash, submission.clientMessageId, fence)
          userBashReserved = true
        })
      } catch {
        // Any receipts already written can ride again once their carrier is rejected.
        throw new StructuredAgentSessionInputNotAdmitted({
          state: 'rejected',
          ...agentSessionFailureWords(
            agentSessionFailureFact('hostFault', { neverReachedAgent: true }),
            {
              surface: 'rejection'
            }
          )
        })
      }
    },
    prepareCatchUp: async (signal) => {
      if (!replacementTarget || signal?.aborted) {
        return
      }
      if (replacementPreparedLinkId === replacementTarget.linkId) {
        return
      }
      const target = replacementTarget
      const prepared = await readReplacementCatchUp(
        ctx.journal,
        {
          sessionId: ctx.sessionId,
          wslDistro: target.wslDistro,
          linkId: target.linkId,
          beforeFence: target.beforeFence,
          submissionId: submission.clientMessageId,
          announce: target.announce,
          signal
        },
        ctx.catchUpFailures
      )
      if (signal?.aborted) {
        return
      }
      replacementPreparedLinkId = target.linkId
      catchUp = prepared
    },
    outgoing: (sent, handoff) => {
      // A plan may only vouch for what the launch gave, with nothing to say.
      const text = plan?.text || null
      const ahead = [handoff, catchUp?.text, mentions].filter((part): part is string => !!part)
      if (!carried && text) {
        // One context block ahead of the words: merging them would glue it on with a single `\n`.
        return {
          ...sent,
          blocks: [{ type: 'text', text: [...ahead, text].join('\n\n') }, ...sent.blocks]
        }
      }
      return prepend(
        withRideAlong(sent, [
          ...(text ? [text] : []),
          ...automationResultsRideAlong(results),
          ...userBashRideAlong(userBash)
        ]),
        ahead
      )
    },
    taken: async (fence) => {
      if (catchUp) {
        await markReplacementCaughtUp(
          ctx.journal,
          catchUp,
          submission.clientMessageId,
          fence,
          ctx.catchUpFailures
        )
      }
      const writeReceipt = ctx.recordRanOptions?.instructions
      if (!plan) {
        return
      }
      const key = plan.instructionsKey
      // At least once: a crash before this write sends them again, which is harmless.
      const instructionsRecorded =
        key !== undefined && context !== null && writeReceipt
          ? await writeReceipt(key, context)
          : false
      plan.given({ instructionsRecorded })
      if (!plan.note) {
        return
      }
      await ctx.journal.appendItem(
        {
          provider: 'orca',
          clientMessageId: `turn-context:${submission.clientMessageId}`
        },
        plan.note,
        { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    }
  }
}

function sendDeliversReplacementCatchUp(
  submission: AgentJournalSubmission,
  body: AgentJournalMessageItem
): boolean {
  if (isPromptCommand(body)) {
    return false
  }
  return (
    body.role === 'user' &&
    (body.from !== undefined ||
      submission.origin === 'host' ||
      agentSessionSendDeliversStoppedHistory(submission, body))
  )
}

function prepend(body: AgentJournalMessageItem, parts: readonly string[]): AgentJournalMessageItem {
  if (parts.length === 0) {
    return body
  }
  return agentSessionSendCarriesStoppedHistory(body)
    ? withRideAlong(body, parts)
    : {
        ...body,
        blocks: [...parts.map((text) => ({ type: 'text' as const, text })), ...body.blocks]
      }
}
