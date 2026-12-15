/* oxlint-disable typescript/consistent-type-assertions -- SAFETY: test doubles supply only the fields the code under test reads. */
import { expect, it, vi } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalMessageItem,
  type AgentJournalRenderItem,
  type AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import type { NativeChatMessage } from '../../../shared/native-chat/native-chat-types'
import { buildAgentSessionHandoffContext } from '../../../shared/native-chat/transcript/agent-session-handoff-context'
import {
  userBashBody,
  userBashClientMessageId,
  userBashOf,
  type UserBashJournalRecord
} from '../../../shared/native-chat/user-bash/user-bash-journal-item'
import type { AgentSessionHandoverContext } from './host/structured-agent-session-host-types'
import { structuredAgentSessionRideAlong } from './structured-agent-session-ride-along'
import { HOST_TEST_SESSION } from './host/testing/structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from './host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  carriedUserBashItems,
  markUserBashItemsRead,
  userBashRideAlong
} from './structured-agent-session-user-bash-ride-along'

const RUN_A: UserBashJournalRecord = {
  runId: 'run-a',
  ptyId: 'pty-a',
  command: 'ls -la',
  cwd: '/tmp',
  state: 'completed',
  exitCode: 0,
  startedAt: 1,
  completedAt: 2,
  output: { head: 'a.txt', byteLength: 5, digest: 'd', truncated: false }
}

const RUN_B: UserBashJournalRecord = {
  ...RUN_A,
  runId: 'run-b',
  ptyId: 'pty-b',
  command: 'pwd',
  startedAt: 3,
  output: { head: '/tmp', byteLength: 4, digest: 'e', truncated: false }
}

const words = (text: string): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text }]
})

function render(run: UserBashJournalRecord, sequence: number): AgentJournalRenderItem {
  return {
    itemId: `item:${run.runId}`,
    revision: 1,
    sequence,
    observedAt: sequence,
    body: userBashBody(run)
  }
}

function journal(
  items: readonly AgentJournalRenderItem[],
  submissions: AgentJournalSubmission[] = []
) {
  const rows: { clientMessageId: string; body: AgentJournalItemBody }[] = []
  const snapshot = {
    sessionId: 's1',
    cursor: { sequence: items.at(-1)?.sequence ?? 0, epoch: 'e1' },
    items,
    submissions
  }
  const store = {
    rows,
    reads: {
      automationResultNotes: async () => snapshot,
      userBashItems: async () => snapshot
    },
    appendItem: async (identity: AgentJournalItemIdentity, body: AgentJournalItemBody) => {
      if ('clientMessageId' in identity) {
        rows.push({ clientMessageId: identity.clientMessageId, body })
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the ride-along reads only these members.
  return store as unknown as AgentSessionHandoverContext['journal'] & { rows: typeof rows }
}

const submission = (
  clientMessageId: string,
  dispatchState: AgentJournalSubmission['dispatchState'] = 'pending'
): AgentJournalSubmission => ({
  clientMessageId,
  fence: 1,
  payloadFingerprint: `fp-${clientMessageId}`,
  dispatchState,
  providerItemId: null,
  reason: null,
  source: { kind: 'user' },
  submittedAt: 1,
  resolvedAt: null
})

const text = (blocks: AgentJournalMessageItem['blocks']): string =>
  blocks.map((block) => (block.type === 'text' ? block.text : '')).join('\n')

it('carries unread non-excluded runs once on a words-only human turn', async () => {
  const store = journal([render(RUN_A, 1)])
  const body = words('next')
  const send = submission('m1')
  const carried = await carriedUserBashItems(store, AGENT_JOURNAL_THREAD_SCOPE, send, body)

  expect(carried).toEqual([RUN_A])
  expect(userBashRideAlong(carried)).toEqual([expect.stringContaining('ls -la')])
})

it('skips excluded, already-read, and non-carrying sends', async () => {
  const excluded = journal([render({ ...RUN_A, excluded: true }, 1)])
  expect(
    await carriedUserBashItems(
      excluded,
      AGENT_JOURNAL_THREAD_SCOPE,
      submission('m1'),
      words('next')
    )
  ).toEqual([])

  const read = journal([render({ ...RUN_A, readWith: 'old' }, 1)], [submission('old', 'accepted')])
  expect(
    await carriedUserBashItems(read, AGENT_JOURNAL_THREAD_SCOPE, submission('m2'), words('next'))
  ).toEqual([])

  const mail: AgentJournalMessageItem = {
    ...words('report'),
    from: { kind: 'agent', senders: [], orchestration: null }
  }
  expect(
    await carriedUserBashItems(
      journal([render(RUN_A, 1)]),
      AGENT_JOURNAL_THREAD_SCOPE,
      submission('m3'),
      mail
    )
  ).toEqual([])
})

it('re-carries a run when the prior carrying send was refused before write', async () => {
  const refused: AgentJournalSubmission = {
    ...submission('m-refused', 'rejected'),
    rejection: agentSessionFailureFact('notDelivered', { neverReachedAgent: true })
  }
  const store = journal([render({ ...RUN_A, readWith: 'm-refused' }, 1)], [refused])
  const carried = await carriedUserBashItems(
    store,
    AGENT_JOURNAL_THREAD_SCOPE,
    submission('m-retry'),
    words('try again')
  )

  expect(carried).toEqual([{ ...RUN_A, readWith: 'm-refused' }])
})

it('merges readWith onto the latest row instead of overwriting newer state', async () => {
  const store = journal([
    render({ ...RUN_A, state: 'completed', exitCode: 0, completedAt: 2, excluded: true }, 1)
  ])
  await markUserBashItemsRead(store, [RUN_A], 'm1', 5)
  expect(store.rows[0]?.body).toMatchObject({
    userBash: { ...RUN_A, state: 'completed', excluded: true, readWith: 'm1' }
  })
})

it('persists the carrier before dispatch', async () => {
  const store = journal([render(RUN_A, 1), render(RUN_B, 2)])
  const carried = [RUN_A, RUN_B]
  await markUserBashItemsRead(store, carried, 'm1', 5)

  expect(store.rows).toHaveLength(2)
  expect(store.rows[0]?.body).toMatchObject({
    userBash: { ...RUN_A, readWith: 'm1' }
  })
  expect(store.rows[1]?.body).toMatchObject({
    userBash: { ...RUN_B, readWith: 'm1' }
  })
})

it('re-carries bash runs after restart when claim happened but dispatch never admitted', async () => {
  const store = journal([render(RUN_A, 1)])
  const body = words('ship it')
  const stalled = submission('m-stalled', 'unknown')
  const ride = structuredAgentSessionRideAlong(
    { sessionId: 's1', journal: store as unknown as AgentSessionHandoverContext['journal'] },
    stalled,
    body
  )
  await ride.claim(1, AGENT_JOURNAL_THREAD_SCOPE)
  expect(store.rows).toEqual([])

  expect(
    await carriedUserBashItems(
      store,
      AGENT_JOURNAL_THREAD_SCOPE,
      submission('m-retry'),
      words('try again')
    )
  ).toEqual([RUN_A])
})

it('injects unread bash runs ahead of the next words-only turn through the ride-along', async () => {
  const store = journal([render(RUN_A, 1)])
  const body = words('ship it')
  const send = submission('m1')
  const ride = structuredAgentSessionRideAlong(
    { sessionId: 's1', journal: store as unknown as AgentSessionHandoverContext['journal'] },
    send,
    body
  )
  await ride.claim(1, AGENT_JOURNAL_THREAD_SCOPE)
  expect(store.rows).toEqual([])
  await ride.reserveUserBash(
    1,
    AGENT_JOURNAL_THREAD_SCOPE,
    (write) => write(),
    () => true
  )
  const outgoing = ride.outgoing(body)

  expect(text(outgoing.blocks)).toContain('ls -la')
  expect(text(outgoing.blocks)).toMatch(/ship it$/)
  expect(store.rows[0]?.clientMessageId).toBe(userBashClientMessageId(RUN_A.runId))
})

it('keeps a completed run reserved across restart when the provider response is lost', async () => {
  const rig = await createQueuedMessageTestRig()
  try {
    await rig
      .journal()
      .appendItem(
        { provider: 'orca', clientMessageId: userBashClientMessageId(RUN_A.runId) },
        userBashBody(RUN_A),
        { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    rig.dispatch.mockRejectedValueOnce(new Error('provider response lost'))
    const carrier = await rig.workingSend()
    await eventually(async () => {
      expect(await rig.submission(carrier)).toMatchObject({ dispatchState: 'unknown' })
    })
    const dispatched = rig.dispatch.mock.calls.find(([input]) => input.clientMessageId === carrier)
    expect(dispatched && text(dispatched[0].body.blocks)).toContain('ls -la')

    await rig.crashRestartHostFromDisk()
    const { journal } = await rig.host.conversation(HOST_TEST_SESSION)
    expect(await journal.reads.userBashItems()).toMatchObject({
      items: [{ body: { userBash: { runId: 'run-a', readWith: carrier } } }],
      submissions: [{ clientMessageId: carrier, dispatchState: 'unknown' }]
    })
    expect(
      await carriedUserBashItems(
        journal,
        AGENT_JOURNAL_THREAD_SCOPE,
        submission('next'),
        words('next turn')
      )
    ).toEqual([])
  } finally {
    await rig.dispose()
  }
})

it('releases a persisted receipt when the next receipt fails before dispatch', async () => {
  const rig = await createQueuedMessageTestRig()
  try {
    const store = rig.journal()
    for (const run of [RUN_A, RUN_B]) {
      await store.appendItem(
        { provider: 'orca', clientMessageId: userBashClientMessageId(run.runId) },
        userBashBody(run),
        { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    }
    const appendItem = store.appendItem.bind(store)
    vi.spyOn(store, 'appendItem').mockImplementation(async (identity, body, options) => {
      const run = userBashOf(body)
      if (run?.runId === 'run-b' && run.readWith) {
        throw new Error('receipt write failed')
      }
      return appendItem(identity, body, options)
    })
    const send = rig.send('send with receipts')
    await vi.waitFor(
      async () => {
        if (
          rig.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)?.child?.phase ===
          'starting'
        ) {
          rig.proveOpen()
        }
        const current = await rig.submission(send.id)
        expect(current, JSON.stringify(current)).toMatchObject({
          dispatchState: 'rejected',
          rejection: { neverReachedAgent: true }
        })
      },
      { timeout: 1000 }
    )
    expect(await send.result).toMatchObject({ ok: true })
    expect(rig.dispatch.mock.calls.some(([input]) => input.clientMessageId === send.id)).toBe(false)
    const carried = await carriedUserBashItems(
      store,
      AGENT_JOURNAL_THREAD_SCOPE,
      submission('next'),
      words('try again')
    )
    expect(carried).toEqual([{ ...RUN_A, readWith: send.id }, RUN_B])
  } finally {
    await rig.dispose()
  }
})

it('leaves excluded and unread bash rows out of provider handoff excerpts', () => {
  const readBlock = (run: UserBashJournalRecord) => ({
    type: 'text' as const,
    text: `$ ${run.command}`,
    presentation: 'user-bash',
    userBash: run
  })
  const messages: NativeChatMessage[] = [
    {
      id: 'u-read',
      role: 'user',
      timestamp: 1,
      source: 'transcript',
      blocks: [readBlock({ ...RUN_A, readWith: 'm1' })]
    },
    {
      id: 'u-unread',
      role: 'user',
      timestamp: 2,
      source: 'transcript',
      blocks: [readBlock(RUN_B)]
    },
    {
      id: 'u-excluded',
      role: 'user',
      timestamp: 3,
      source: 'transcript',
      blocks: [readBlock({ ...RUN_A, runId: 'run-x', excluded: true, readWith: 'm1' })]
    }
  ]

  const excerpt = buildAgentSessionHandoffContext(messages)
  expect(excerpt).toContain('ls -la')
  expect(excerpt).not.toContain('pwd')
  expect(excerpt).not.toContain('run-x')
})
