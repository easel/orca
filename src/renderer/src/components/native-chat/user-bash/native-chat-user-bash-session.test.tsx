/* oxlint-disable typescript/consistent-type-assertions -- SAFETY: test doubles supply only the fields the code under test reads. */
// @vitest-environment happy-dom
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { userBashBody } from '../../../../../shared/native-chat/user-bash/user-bash-journal-item'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import { useNativeChatUserBashSession } from './NativeChatUserBashRow'

const callStructuredAgentSession = vi.fn()
let exitPtyOnAttach = false

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: (...args: unknown[]) => callStructuredAgentSession(...args)
}))

vi.mock('@/components/terminal-pane/pty-transport/ipc/pty-transport', () => ({
  createIpcPtyTransport: () => ({
    attach: ({ callbacks }: { callbacks: { onExit?: () => void; onConnect?: () => void } }) => {
      callbacks.onConnect?.()
      if (exitPtyOnAttach) {
        callbacks.onExit?.()
      }
    },
    destroy: () => {},
    sendInput: () => {},
    isConnected: () => true
  })
}))

vi.mock('@/components/standalone-terminal/open-standalone-terminal', () => ({
  openStandaloneTerminal: () => ({
    terminal: {
      cols: 80,
      rows: 24,
      focus: () => {},
      loadAddon: () => {},
      onResize: () => ({ dispose: () => {} }),
      options: {}
    },
    write: () => {},
    dispose: () => {}
  })
}))

vi.mock('@/components/standalone-terminal/rendering/preview-terminal-ligatures', () => ({
  syncPreviewTerminalLigatures: () => {}
}))

afterEach(() => {
  cleanup()
  callStructuredAgentSession.mockReset()
  exitPtyOnAttach = false
})

function journalItem(record: Parameters<typeof userBashBody>[0]): AgentJournalRenderItem {
  return {
    itemId: `journal-${record.runId}`,
    revision: 1,
    sequence: 1,
    observedAt: 0,
    body: userBashBody(record)
  }
}

const localTarget = { kind: 'local' as const }
const baseTransport = {
  onError: vi.fn()
} as unknown as NativeChatStructuredComposerTransport

it('rehydrates a running journal row so the dock returns after remount', () => {
  const { result } = renderHook(() =>
    useNativeChatUserBashSession({
      sessionId: 'session-1',
      target: localTarget,
      journalItems: [
        journalItem({
          runId: 'run-live',
          ptyId: 'pty-live',
          command: 'sleep 30',
          cwd: '/repo',
          state: 'running',
          exitCode: null,
          startedAt: 1_700_000_000_000
        })
      ],
      onError: vi.fn()
    })
  )
  expect(result.current.dock).not.toBeNull()
})

it('refuses a second bash run while one is active', async () => {
  callStructuredAgentSession.mockResolvedValue({ runId: 'run-1', ptyId: 'pty-1' })
  const { result } = renderHook(() =>
    useNativeChatUserBashSession({
      sessionId: 'session-1',
      target: localTarget,
      journalItems: [],
      onError: vi.fn()
    })
  )
  const transport = result.current.wrapComposerTransport(baseTransport)
  await act(async () => transport.runUserBash!('echo one'))
  expect(result.current.dock).not.toBeNull()

  const onError = vi.fn()
  const busyTransport = result.current.wrapComposerTransport({
    ...baseTransport,
    onError
  } as NativeChatStructuredComposerTransport)
  await expect(act(async () => busyTransport.runUserBash!('echo two'))).rejects.toThrow()
  expect(onError).toHaveBeenCalledWith('A shell command is already running.')
})

it('clears the dock when the capture PTY exits', async () => {
  exitPtyOnAttach = true
  callStructuredAgentSession.mockResolvedValue({ runId: 'run-exit', ptyId: 'pty-exit' })
  const { result } = renderHook(() =>
    useNativeChatUserBashSession({
      sessionId: 'session-1',
      target: localTarget,
      journalItems: [],
      onError: vi.fn()
    })
  )
  const transport = result.current.wrapComposerTransport(baseTransport)
  await act(async () => transport.runUserBash!('echo bye'))
  expect(result.current.dock).not.toBeNull()
  render(<>{result.current.dock}</>)
  await act(async () => {})
  expect(result.current.dock).toBeNull()
})
