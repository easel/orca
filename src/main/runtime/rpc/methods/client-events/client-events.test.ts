/* oxlint-disable typescript/consistent-type-assertions -- SAFETY: test doubles supply only the fields the code under test reads. */
import { describe, expect, it } from 'vitest'
import type { RuntimeClientEvent } from '../../../../../shared/remote-runtime/session-graph/runtime-client-events'
import { USER_BASH_TERMINAL_ID_PREFIX } from '../../../../../shared/native-chat/user-bash/user-bash-terminal-id'
import { desktopRuntimeDispatchOptions } from '../../../../ipc/runtime-client/desktop-renderer-runtime-capabilities'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import { CLIENT_EVENT_METHODS } from './client-events'

const PRIVATE_PTY = `${USER_BASH_TERMINAL_ID_PREFIX}sleep`
const SHARED_PTY = 'pty-shared'
const PRIVATE_HANDLE = `term_${PRIVATE_PTY}`
const SHARED_HANDLE = 'term_shared'
const OPAQUE_PRIVATE_HANDLE = 'term_opaque_sleep'
const WORKTREE_ID = 'ws-1'

const sleepSnapshot: Extract<RuntimeClientEvent, { type: 'worktreeTerminalSleepState' }> = {
  type: 'worktreeTerminalSleepState',
  worktreeId: WORKTREE_ID,
  generation: 1,
  phase: 'committed',
  ptyIds: [PRIVATE_PTY, SHARED_PTY],
  terminalHandles: [PRIVATE_HANDLE, OPAQUE_PRIVATE_HANDLE, SHARED_HANDLE]
}

function runtimeMock(abort: AbortSignal): OrcaRuntimeService {
  return {
    getRuntimeId: () => 'host',
    onClientEvent: () => () => {},
    registerSubscriptionCleanup: (_id: string, cleanup: () => void) => {
      abort.addEventListener('abort', cleanup, { once: true })
    },
    getClientSettings: () => ({}),
    bots: { list: () => [] },
    getTerminalSleepClientEventSnapshot: () => [sleepSnapshot],
    clientEventHeard: () => true,
    resolveLiveLeafForHandle: () => null,
    resolveRecordedTerminalSleepPtyId: (handle: string, worktreeId: string) =>
      worktreeId === WORKTREE_ID && handle === OPAQUE_PRIVATE_HANDLE ? PRIVATE_PTY : null
  } as unknown as OrcaRuntimeService
}

async function sleepEventsFromSubscribe(
  ctx: Record<string, unknown>
): Promise<Extract<RuntimeClientEvent, { type: 'worktreeTerminalSleepState' }>[]> {
  const events: RuntimeClientEvent[] = []
  const abort = new AbortController()
  const dispatcher = new RpcDispatcher({
    runtime: runtimeMock(abort.signal),
    methods: CLIENT_EVENT_METHODS
  })
  const done = dispatcher.dispatchStreamingObjects(
    {
      id: 'subscribe',
      authToken: '',
      method: 'runtime.clientEvents.subscribe',
      params: {}
    },
    (response) => {
      if (response.ok && response.result && typeof response.result === 'object') {
        const result = response.result as { type?: string }
        if (result.type && result.type !== 'ready' && result.type !== 'end') {
          events.push(result as RuntimeClientEvent)
        }
      }
    },
    { ...ctx, signal: abort.signal }
  )
  await Promise.resolve()
  abort.abort()
  await done
  return events.filter(
    (event): event is Extract<RuntimeClientEvent, { type: 'worktreeTerminalSleepState' }> =>
      event.type === 'worktreeTerminalSleepState'
  )
}

describe('runtime.clientEvents.subscribe terminal sleep snapshot replay', () => {
  it('strips private capture terminals from replayed sleep state for a paired caller', async () => {
    await expect(
      sleepEventsFromSubscribe({
        clientKind: 'runtime',
        connectionId: 'paired-conn',
        pairedDeviceId: 'paired-device',
        caller: { kind: 'paired-device', deviceId: 'paired-device' }
      })
    ).resolves.toEqual([
      {
        type: 'worktreeTerminalSleepState',
        worktreeId: WORKTREE_ID,
        generation: 1,
        phase: 'committed',
        ptyIds: [SHARED_PTY],
        terminalHandles: [SHARED_HANDLE]
      }
    ])
  })

  it('replays private capture terminals to the verified desktop renderer', async () => {
    await expect(
      sleepEventsFromSubscribe(
        desktopRuntimeDispatchOptions('desktop-renderer:42:1', new AbortController().signal)
      )
    ).resolves.toEqual([sleepSnapshot])
  })
})
