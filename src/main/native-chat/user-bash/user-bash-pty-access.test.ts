/* oxlint-disable typescript/consistent-type-assertions -- SAFETY: test doubles supply only the fields the code under test reads. */
import { describe, expect, it } from 'vitest'
import { HumanOnlyRpcForbiddenError } from '../../runtime/rpc/methods/structured-sessions/user-bash/user-bash-gate'
import { DESKTOP_RPC_CALLER } from '../../runtime/rpc/callers/rpc-caller-identity'
import { USER_BASH_TERMINAL_ID_PREFIX } from '../../../shared/native-chat/user-bash/user-bash-terminal-id'
import {
  assertHumanDesktopUserBashTerminalAccess,
  assertUserBashRpcTarget
} from './user-bash-pty-access'

const PRIVATE_TAB = `${USER_BASH_TERMINAL_ID_PREFIX}nested`
const phoneCaller = {
  caller: { kind: 'paired-device' as const, deviceId: 'phone-1' },
  clientKind: 'runtime' as const,
  clientId: 'mobile',
  connectionId: 'mobile:1:1'
}

describe('user-bash capture pty access', () => {
  it('tracks capture PTYs and refuses non-desktop terminal access', () => {
    const runtime = {
      resolveLiveLeafForHandle: () => ({ ptyId: 'orca-user-bash-123' })
    }

    expect(() =>
      assertHumanDesktopUserBashTerminalAccess(
        {
          caller: { kind: 'paired-device', deviceId: 'phone-1' },
          clientKind: 'runtime',
          clientId: 'mobile',
          connectionId: 'mobile:1:1'
        },
        runtime as never,
        'handle-capture'
      )
    ).toThrow(HumanOnlyRpcForbiddenError)

    expect(() =>
      assertHumanDesktopUserBashTerminalAccess(
        {
          caller: DESKTOP_RPC_CALLER,
          clientKind: 'runtime',
          clientId: 'desktop-renderer',
          connectionId: 'desktop-renderer:42:1'
        },
        runtime as never,
        'handle-capture'
      )
    ).not.toThrow()
  })

  it.each([
    ['session.tabs.move', { worktree: 'id:ws-1', sourceTabId: PRIVATE_TAB, targetTabId: 'tab-1' }],
    [
      'layout.apply',
      {
        command: {
          type: 'moveTabs',
          workspace: 'ws-1',
          toGroupId: 'group-1',
          moves: [{ tabId: PRIVATE_TAB, index: 0 }]
        }
      }
    ],
    [
      'terminal.adoptOrphans',
      {
        worktree: 'id:ws-1',
        expectedTopologyRevision: 0,
        claims: [
          {
            tabId: PRIVATE_TAB,
            ptyId: 'pty-1',
            terminal: 'term-1',
            leafId: 'leaf-1',
            incarnationId: 'inc-1'
          }
        ]
      }
    ],
    ['terminal.split', { pane: { worktreeId: 'ws-1', tabId: PRIVATE_TAB, leafId: 'leaf-1' } }]
  ])('refuses a phone when nested ids name a private run on %s', (method, params) => {
    expect(() =>
      assertUserBashRpcTarget(
        phoneCaller,
        { resolveLiveLeafForHandle: () => null } as never,
        method,
        params
      )
    ).toThrow(HumanOnlyRpcForbiddenError)
  })

  it('refuses a phone when a private id names an object key', () => {
    expect(() =>
      assertUserBashRpcTarget(
        phoneCaller,
        { resolveLiveLeafForHandle: () => null } as never,
        'layout.apply',
        { command: { type: 'renameTabs', workspace: 'ws-1', renames: { [PRIVATE_TAB]: 'x' } } }
      )
    ).toThrow(HumanOnlyRpcForbiddenError)
  })

  it('refuses a phone when a nested opaque handle resolves to a private run', () => {
    expect(() =>
      assertUserBashRpcTarget(
        phoneCaller,
        {
          resolveLiveLeafForHandle: (handle: string) =>
            handle === 'term_opaque' ? { ptyId: PRIVATE_TAB } : null
        } as never,
        'layout.apply',
        {
          command: {
            type: 'renameTabs',
            workspace: 'ws-1',
            renames: [{ nested: { targetHandle: 'term_opaque' }, title: 'x' }]
          }
        }
      )
    ).toThrow(HumanOnlyRpcForbiddenError)
  })

  it('refuses a phone when deeply nested ids name a private run', () => {
    expect(() =>
      assertUserBashRpcTarget(
        phoneCaller,
        { resolveLiveLeafForHandle: () => null } as never,
        'layout.apply',
        {
          command: {
            type: 'renameTabs',
            workspace: 'ws-1',
            renames: [{ nested: { targetTabId: PRIVATE_TAB }, title: 'x' }]
          }
        }
      )
    ).toThrow(HumanOnlyRpcForbiddenError)
  })
})
