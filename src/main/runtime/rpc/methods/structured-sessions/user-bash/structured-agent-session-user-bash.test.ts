/* oxlint-disable typescript/consistent-type-assertions -- SAFETY: test doubles supply only the fields the code under test reads. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../../../shared/remote-runtime/cli-agent-caller-capability'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import {
  ExcludeUserBashParams,
  StartUserBashParams
} from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-user-bash-params'
import {
  userBashBody,
  userBashClientMessageId,
  type UserBashJournalRecord
} from '../../../../../../shared/native-chat/user-bash/user-bash-journal-item'
import { USER_BASH_EXIT_WRITE_RETRY_BUDGET_MS } from '../../../../../../shared/native-chat/user-bash/user-bash-limits'
import { desktopRuntimeDispatchOptions } from '../../../../../ipc/runtime-client/desktop-renderer-runtime-capabilities'
import { DESKTOP_RPC_CALLER } from '../../../callers/rpc-caller-identity'
import { RpcDispatcher } from '../../../dispatcher'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { StructuredAgentSessionTaskQueue } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-task-queue'
import {
  call,
  clearStructuredHostStub,
  hostStub
} from '../protocol/structured-agent-session-rpc.test-fixture'
import {
  SESSION,
  STRUCTURED_CLIENT
} from '../protocol/structured-agent-session-rpc-client.test-fixture'
import { STRUCTURED_AGENT_SESSION_USER_BASH_METHODS } from './structured-agent-session-user-bash'

const launchUserBashPty = vi.hoisted(() => vi.fn())
const attachUserBashCapture = vi.hoisted(() => vi.fn())

vi.mock('../../../../../native-chat/user-bash/user-bash-pty-launch', () => ({
  launchUserBashPty
}))

vi.mock('../../../../../native-chat/user-bash/user-bash-capture', () => ({
  attachUserBashCapture
}))

const RUN_RECORD: UserBashJournalRecord = {
  runId: 'run-1',
  ptyId: 'pty-1',
  command: 'echo hi',
  cwd: '/repo',
  state: 'running',
  exitCode: null,
  startedAt: 1
}

const localLocation = {
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  wslDistro: null,
  workspaceId: 'workspace-1',
  workspaceKind: 'git-worktree' as const
}

function warmHost(
  overrides: Partial<StructuredAgentSessionHost> = {},
  beforeAppend?: (body: ReturnType<typeof userBashBody>) => void
) {
  const rows = new Map<string, ReturnType<typeof userBashBody>>()
  const tasks = new StructuredAgentSessionTaskQueue()
  const conversation = vi.fn(async () => ({
    journal: {
      reads: {
        userBashItems: async () => ({
          sessionId: SESSION,
          cursor: { epoch: 'e1', sequence: 0 },
          items: [...rows.entries()].map(([itemId, body], index) => ({
            itemId,
            revision: 1,
            sequence: index + 1,
            observedAt: index + 1,
            body
          })),
          submissions: []
        })
      },
      appendItem: vi.fn(async (_identity, body) => {
        beforeAppend?.(body)
        if ('clientMessageId' in _identity) {
          rows.set(_identity.clientMessageId, body)
        }
      })
    }
  }))
  setStructuredAgentSessionHost(
    Object.assign(hostStub(), {
      attentionReads: {
        sessionLocation: () => localLocation
      },
      conversation,
      serialize: tasks.serialize.bind(tasks),
      deps: {
        ...(hostStub() as unknown as StructuredAgentSessionHost).deps,
        store: {
          getConversation: () => ({ currentFence: 1 }),
          getRecord: () => null
        }
      },
      ...overrides
    })
  )
  return rows
}

const desktopClient = {
  ...STRUCTURED_CLIENT,
  caller: DESKTOP_RPC_CALLER,
  clientId: 'desktop-renderer',
  connectionId: 'desktop-renderer:42:1'
}

const methods = [...STRUCTURED_AGENT_SESSION_USER_BASH_METHODS]
const runtimeOverrides = { subscribeToPtyExit: () => () => {} }

beforeEach(() => {
  launchUserBashPty.mockReset()
  attachUserBashCapture.mockReset()
  attachUserBashCapture.mockReturnValue({
    dispose: vi.fn(),
    finish: vi.fn(async () => null)
  })
  launchUserBashPty.mockResolvedValue({
    status: 'running',
    ptyId: 'pty-1',
    handle: 'handle-1',
    cwd: '/repo',
    shell: '/bin/zsh'
  })
  warmHost()
})

afterEach(() => {
  clearStructuredHostStub()
})

describe('structured-agent-session user bash RPC', () => {
  it('parses strict params only', () => {
    expect(StartUserBashParams.safeParse({ sessionId: SESSION, command: 'id' }).success).toBe(true)
    expect(
      StartUserBashParams.safeParse({
        sessionId: SESSION,
        command: 'id',
        workspaceId: 'forged'
      }).success
    ).toBe(false)
    expect(
      ExcludeUserBashParams.safeParse({ sessionId: SESSION, runId: 'run-1', excluded: true })
        .success
    ).toBe(true)
  })

  it('refuses non-desktop callers through the real registration', async () => {
    const dispatcher = new RpcDispatcher({
      runtime: { getRuntimeId: () => 'rt-1' } as never,
      methods
    })
    const req = {
      id: 'req-1',
      authToken: 'tok',
      method: 'agentSession.startUserBash',
      params: { sessionId: SESSION, command: 'id' }
    }
    const cliOpts = {
      clientKind: 'runtime' as const,
      clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY]
    }
    expect(await dispatcher.dispatch(req, cliOpts)).toMatchObject({
      ok: false,
      error: { code: 'forbidden' }
    })
    expect(launchUserBashPty).not.toHaveBeenCalled()
  })

  it('admits the proven local desktop caller through the real registration', async () => {
    warmHost()
    const dispatcher = new RpcDispatcher({
      runtime: {
        getRuntimeId: () => 'rt-1',
        subscribeToPtyExit: () => () => {}
      } as never,
      methods
    })
    const req = {
      id: 'req-1',
      authToken: 'tok',
      method: 'agentSession.startUserBash',
      params: { sessionId: SESSION, command: 'id' }
    }
    const desktopOpts = desktopRuntimeDispatchOptions(
      'desktop-renderer:42:1',
      new AbortController().signal,
      req.method
    )
    const response = await dispatcher.dispatch(req, desktopOpts)
    expect(response).toMatchObject({
      ok: true,
      result: { ptyId: 'pty-1', handle: 'handle-1', cwd: '/repo' }
    })
    expect(launchUserBashPty).toHaveBeenCalledWith(expect.anything(), {
      workspaceId: 'workspace-1',
      command: 'id',
      cols: undefined,
      rows: undefined
    })
  })

  it('derives workspaceId from the session host, never client input', async () => {
    await expect(
      call(
        'agentSession.startUserBash',
        { sessionId: SESSION, command: 'pwd', workspaceId: 'forged' },
        desktopClient,
        runtimeOverrides,
        methods
      )
    ).resolves.toMatchObject({ ok: false })
    await expect(
      call(
        'agentSession.startUserBash',
        { sessionId: SESSION, command: 'pwd' },
        desktopClient,
        runtimeOverrides,
        methods
      )
    ).resolves.toMatchObject({
      ok: true,
      result: expect.objectContaining({ cwd: '/repo' })
    })
    expect(launchUserBashPty).toHaveBeenCalledWith(expect.anything(), {
      workspaceId: 'workspace-1',
      command: 'pwd',
      cols: undefined,
      rows: undefined
    })
  })

  it('refuses remote session locations without launching', async () => {
    warmHost({
      attentionReads: {
        workspace: async () => [],
        sessionLocation: () => ({
          executionHostId: 'ssh:host-1',
          wslDistro: null,
          workspaceId: 'workspace-1',
          workspaceKind: 'git-worktree'
        })
      }
    })
    await expect(
      call(
        'agentSession.startUserBash',
        { sessionId: SESSION, command: 'pwd' },
        desktopClient,
        runtimeOverrides,
        methods
      )
    ).resolves.toMatchObject({ ok: false })
    expect(launchUserBashPty).not.toHaveBeenCalled()
  })

  it('fails closed when one-shot isolation is unavailable on the host', async () => {
    launchUserBashPty.mockRejectedValue(new Error('one_shot_isolation_unsupported'))
    await expect(
      call(
        'agentSession.startUserBash',
        { sessionId: SESSION, command: 'pwd' },
        desktopClient,
        runtimeOverrides,
        methods
      )
    ).resolves.toMatchObject({ ok: false })
  })

  it('preserves exit data when Exclude races finalization of an already-exited PTY', async () => {
    const rows = warmHost()
    const finishing = Promise.withResolvers<void>()
    const capture = Promise.withResolvers<null>()
    attachUserBashCapture.mockReturnValue({
      dispose: () => {},
      finish: () => {
        finishing.resolve()
        return capture.promise
      }
    })
    const runtime = {
      subscribeToPtyExit: (_ptyId: string, listener: () => void) => {
        listener()
        return () => {}
      },
      waitForTerminal: async () => ({ exitCode: 7 })
    }
    const started = await call(
      'agentSession.startUserBash',
      { sessionId: SESSION, command: 'pwd' },
      desktopClient,
      runtime,
      methods
    )
    expect(started).toMatchObject({ ok: true })
    const runId = [...rows.values()][0].userBash.runId
    await finishing.promise
    const excluded = call(
      'agentSession.excludeUserBash',
      { sessionId: SESSION, runId, excluded: true },
      desktopClient,
      runtime,
      methods
    )
    capture.resolve(null)
    await expect(excluded).resolves.toMatchObject({ ok: true })
    await vi.waitFor(() =>
      expect(rows.get(userBashClientMessageId(runId))?.userBash).toMatchObject({
        state: 'completed',
        exitCode: 7,
        excluded: true
      })
    )
  })

  it('leaves a running row when exit writes keep failing past the retry budget', async () => {
    vi.useFakeTimers()
    let completedAttempts = 0
    const rows = warmHost({}, (body) => {
      if (body.userBash.state === 'completed') {
        completedAttempts += 1
        throw new Error('journal permanently unavailable')
      }
    })
    const exited = Promise.withResolvers<() => void>()
    const runtime = {
      subscribeToPtyExit: (_ptyId: string, listener: () => void) => {
        exited.resolve(listener)
        return () => {}
      },
      waitForTerminal: async () => ({ exitCode: 9 })
    }
    await call(
      'agentSession.startUserBash',
      { sessionId: SESSION, command: 'pwd' },
      desktopClient,
      runtime,
      methods
    )
    const notifyExit = await exited.promise
    notifyExit()
    while (completedAttempts === 0) {
      await vi.runOnlyPendingTimersAsync()
    }
    const maxTicks = Math.ceil(USER_BASH_EXIT_WRITE_RETRY_BUDGET_MS / 50) + 8
    for (let tick = 0; tick < maxTicks; tick += 1) {
      await vi.runOnlyPendingTimersAsync()
    }
    const runId = [...rows.values()][0]?.userBash.runId
    expect(rows.get(userBashClientMessageId(runId))?.userBash).toMatchObject({
      state: 'running'
    })
    expect(completedAttempts).toBeGreaterThan(0)
    vi.useRealTimers()
  })

  it('retries a deferred exit record on the next startUserBash', async () => {
    vi.useFakeTimers()
    let completedAttempts = 0
    const rows = warmHost({}, (body) => {
      if (body.userBash.state === 'completed') {
        completedAttempts += 1
        if (completedAttempts === 1) {
          throw new Error('journal permanently unavailable')
        }
      }
    })
    const exited = Promise.withResolvers<() => void>()
    const runtime = {
      subscribeToPtyExit: (_ptyId: string, listener: () => void) => {
        exited.resolve(listener)
        return () => {}
      },
      waitForTerminal: async () => ({ exitCode: 4 })
    }
    await call(
      'agentSession.startUserBash',
      { sessionId: SESSION, command: 'pwd' },
      desktopClient,
      runtime,
      methods
    )
    const notifyExit = await exited.promise
    notifyExit()
    while (completedAttempts === 0) {
      await vi.runOnlyPendingTimersAsync()
    }
    const maxTicks = Math.ceil(USER_BASH_EXIT_WRITE_RETRY_BUDGET_MS / 50) + 8
    for (let tick = 0; tick < maxTicks; tick += 1) {
      await vi.runOnlyPendingTimersAsync()
    }
    const runId = [...rows.values()][0]?.userBash.runId
    expect(rows.get(userBashClientMessageId(runId))?.userBash).toMatchObject({ state: 'running' })

    launchUserBashPty.mockResolvedValueOnce({
      status: 'running',
      ptyId: 'pty-2',
      handle: 'handle-2',
      cwd: '/repo',
      shell: '/bin/zsh'
    })
    await call(
      'agentSession.startUserBash',
      { sessionId: SESSION, command: 'id' },
      desktopClient,
      runtime,
      methods
    )
    await vi.waitFor(() =>
      expect(rows.get(userBashClientMessageId(runId))?.userBash).toMatchObject({
        state: 'completed',
        exitCode: 4
      })
    )
    vi.useRealTimers()
  })

  it('finishes the durable row after a failed exit update', async () => {
    const firstCompletion = Promise.withResolvers<void>()
    let failed = false
    const rows = warmHost({}, (body) => {
      if (body.userBash.state === 'completed' && !failed) {
        failed = true
        firstCompletion.resolve()
        throw new Error('journal temporarily unavailable')
      }
    })
    const exited = Promise.withResolvers<() => void>()
    const runtime = {
      subscribeToPtyExit: (_ptyId: string, listener: () => void) => {
        exited.resolve(listener)
        return () => {}
      },
      waitForTerminal: async () => ({ exitCode: 23 })
    }
    await expect(
      call(
        'agentSession.startUserBash',
        { sessionId: SESSION, command: 'pwd' },
        desktopClient,
        runtime,
        methods
      )
    ).resolves.toMatchObject({ ok: true })
    const notifyExit = await exited.promise
    notifyExit()
    await firstCompletion.promise
    await vi.waitFor(() =>
      expect([...rows.values()][0]?.userBash).toMatchObject({ state: 'completed', exitCode: 23 })
    )
  })

  it('stops the exact PTY when the journal fails and closing the surface cannot confirm exit', async () => {
    const rows = warmHost({}, () => {
      throw new Error('start record unavailable')
    })
    const stopped: string[] = []
    await expect(
      call(
        'agentSession.startUserBash',
        { sessionId: SESSION, command: 'pwd' },
        desktopClient,
        {
          ...runtimeOverrides,
          closeTerminal: async () => ({ ptyKilled: false }),
          stopUnrecordedUserBashPty: async (ptyId: string) => {
            stopped.push(ptyId)
            return true
          }
        },
        methods
      )
    ).resolves.toMatchObject({ ok: false })
    expect(rows.size).toBe(0)
    expect(stopped).toEqual(['pty-1'])
  })

  it('refuses excluding a run that is still running', async () => {
    const appendItem = vi.fn(async () => undefined)
    setStructuredAgentSessionHost(
      Object.assign(hostStub(), {
        attentionReads: {
          sessionLocation: () => localLocation
        },
        conversation: async () => ({
          journal: {
            reads: {
              userBashItems: async () => ({
                sessionId: SESSION,
                cursor: { epoch: 'e1', sequence: 1 },
                items: [
                  {
                    itemId: 'item:1',
                    revision: 1,
                    sequence: 1,
                    observedAt: 1,
                    body: userBashBody(RUN_RECORD)
                  }
                ],
                submissions: []
              })
            },
            appendItem
          }
        }),
        serialize: async (_id: string, task: () => Promise<void>) => {
          await task()
        },
        deps: {
          store: { getConversation: () => ({ currentFence: 1 }) }
        }
      })
    )
    await expect(
      call(
        'agentSession.excludeUserBash',
        { sessionId: SESSION, runId: RUN_RECORD.runId, excluded: true },
        desktopClient,
        runtimeOverrides,
        methods
      )
    ).resolves.toMatchObject({
      ok: false,
      error: { message: 'Cannot exclude a Bash Mode run that is still running.' }
    })
    expect(appendItem).not.toHaveBeenCalled()
  })

  it('refuses excluding a run the agent already read', async () => {
    const appendItem = vi.fn(async () => undefined)
    setStructuredAgentSessionHost(
      Object.assign(hostStub(), {
        attentionReads: {
          sessionLocation: () => localLocation
        },
        conversation: async () => ({
          journal: {
            reads: {
              userBashItems: async () => ({
                sessionId: SESSION,
                cursor: { epoch: 'e1', sequence: 1 },
                items: [
                  {
                    itemId: 'item:1',
                    revision: 1,
                    sequence: 1,
                    observedAt: 1,
                    body: userBashBody({
                      ...RUN_RECORD,
                      state: 'completed',
                      exitCode: 0,
                      readWith: 'msg-1'
                    })
                  }
                ],
                submissions: []
              })
            },
            appendItem
          }
        }),
        serialize: async (_id: string, task: () => Promise<void>) => {
          await task()
        },
        deps: {
          store: { getConversation: () => ({ currentFence: 1 }) }
        }
      })
    )
    await expect(
      call(
        'agentSession.excludeUserBash',
        { sessionId: SESSION, runId: RUN_RECORD.runId, excluded: true },
        desktopClient,
        runtimeOverrides,
        methods
      )
    ).resolves.toMatchObject({
      ok: false,
      error: { message: 'Cannot exclude a Bash Mode run the agent already read.' }
    })
    expect(appendItem).not.toHaveBeenCalled()
  })

  it('excludes an existing run without calling host.send', async () => {
    const host = hostStub()
    const send = vi.spyOn(host, 'send')
    const appendItem = vi.fn(async () => undefined)
    setStructuredAgentSessionHost(
      Object.assign(host, {
        attentionReads: {
          sessionLocation: () => localLocation
        },
        conversation: async () => ({
          journal: {
            reads: {
              userBashItems: async () => ({
                sessionId: SESSION,
                cursor: { epoch: 'e1', sequence: 1 },
                items: [
                  {
                    itemId: 'item:1',
                    revision: 1,
                    sequence: 1,
                    observedAt: 1,
                    body: userBashBody({ ...RUN_RECORD, state: 'completed', exitCode: 0 })
                  }
                ],
                submissions: []
              })
            },
            appendItem
          }
        }),
        serialize: async (_id: string, task: () => Promise<void>) => {
          await task()
        },
        deps: {
          store: { getConversation: () => ({ currentFence: 1 }) }
        }
      })
    )
    const completed = { ...RUN_RECORD, state: 'completed' as const, exitCode: 0 }
    await expect(
      call(
        'agentSession.excludeUserBash',
        { sessionId: SESSION, runId: RUN_RECORD.runId, excluded: true },
        desktopClient,
        runtimeOverrides,
        methods
      )
    ).resolves.toMatchObject({
      ok: true,
      result: { runId: RUN_RECORD.runId, excluded: true }
    })
    expect(appendItem).toHaveBeenCalledWith(
      { provider: 'orca', clientMessageId: userBashClientMessageId(RUN_RECORD.runId) },
      userBashBody({ ...completed, excluded: true }),
      expect.objectContaining({ turnScope: { kind: 'thread' } })
    )
    expect(send).not.toHaveBeenCalled()
  })
})
