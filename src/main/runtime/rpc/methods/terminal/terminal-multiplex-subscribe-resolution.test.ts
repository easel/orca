/* oxlint-disable typescript/consistent-type-assertions -- SAFETY: test doubles supply only the fields the code under test reads. */
import { describe, expect, it, vi } from 'vitest'
import { USER_BASH_TERMINAL_ID_PREFIX } from '../../../../../shared/native-chat/user-bash/user-bash-terminal-id'
import { resolveMultiplexSubscribePty } from './terminal-multiplex-subscribe-resolution'
import type {
  MultiplexSubscribeRequest,
  TerminalMultiplexConnection
} from './terminal-multiplex-connection'

type TestState = TerminalMultiplexConnection & {
  errors: { streamId: number; message: string }[]
  emitted: { type: string; streamId: number }[]
}

function mockState(
  resolveLiveLeafForHandle: () => { ptyId: string | null }
): TestState & { runtime: { requestRendererTerminalTabMount: ReturnType<typeof vi.fn> } } {
  const errors: TestState['errors'] = []
  const emitted: TestState['emitted'] = []
  const requestRendererTerminalTabMount = vi.fn()
  const registerBinaryStreamHandler = vi.fn(() => () => {})
  return {
    closed: false,
    allowUserBash: false,
    streams: new Map(),
    pendingPtyWaitControllers: new Map(),
    runtime: {
      resolveLiveLeafForHandle,
      requestRendererTerminalTabMount,
      waitForLeafPtyId: vi.fn()
    },
    ptyWaitAdmission: {
      hasRoom: () => true,
      acquire: async () => true,
      release: () => {}
    },
    registerBinaryStreamHandler,
    signal: undefined,
    detachStream: vi.fn(),
    cancelPendingPtyWaits: vi.fn(),
    sendStreamError: (streamId, message) => {
      errors.push({ streamId, message })
    },
    emit: (event) => {
      emitted.push(event)
    },
    errors,
    emitted
  } as unknown as TestState & {
    runtime: { requestRendererTerminalTabMount: ReturnType<typeof vi.fn> }
  }
}

describe('resolveMultiplexSubscribePty user-bash gate', () => {
  it('refuses by private handle before resolving a stale leaf', () => {
    const handle = `term_${USER_BASH_TERMINAL_ID_PREFIX}stale`
    const state = mockState(() => {
      throw new Error('stale')
    })
    const request = {
      streamId: 2,
      terminal: handle,
      client: { id: 'mobile-1', type: 'mobile' as const },
      viewport: { cols: 80, rows: 24 }
    } as MultiplexSubscribeRequest

    expect(resolveMultiplexSubscribePty(state, request)).toBeNull()

    expect(state.errors).toEqual([{ streamId: 2, message: 'forbidden' }])
    expect(state.emitted).toEqual([{ type: 'end', streamId: 2 }])
  })

  it('refuses by handle before mounting an unconnected private run', async () => {
    const handle = `term_${USER_BASH_TERMINAL_ID_PREFIX}pending`
    const state = mockState(() => ({ ptyId: null }))
    const request = {
      streamId: 1,
      terminal: handle,
      client: { id: 'mobile-1', type: 'mobile' as const },
      viewport: { cols: 80, rows: 24 }
    } as MultiplexSubscribeRequest

    expect(resolveMultiplexSubscribePty(state, request)).toBeNull()

    expect(state.runtime.requestRendererTerminalTabMount).not.toHaveBeenCalled()
    expect(state.errors).toEqual([{ streamId: 1, message: 'forbidden' }])
    expect(state.emitted).toEqual([{ type: 'end', streamId: 1 }])
  })
})
